import Foundation

/// How a search reads. Mirrors `SearchPlan` in `packages/shared`.
struct SearchPlan: Equatable {
    /// Everyone named, by person ID. A result has them all.
    var people: [String] = []
    /// Tags named, as stored.
    var tags: [String] = []
    var kind: ItemKind?
    var years: ClosedRange<Int>?
    /// 1 to 12, only ever alongside `years`.
    var month: Int?
    /// The words left to match by what is in the picture, tags included. Empty when nothing is.
    var text = ""

    /// Whether it asks for anything the server's picture search can answer.
    var narrows: Bool { !text.isEmpty || !people.isEmpty || !tags.isEmpty }
}

/// The Swift counterpart of `parseSearchQuery` in `packages/shared/src/search.ts`. Keep the two in step.
enum SearchQuery {
    static let maxLength = 200

    private static let videoWords: Set<String> = ["video", "videos", "movie", "movies", "clip", "clips", "tape", "tapes", "film", "films"]
    private static let photoWords: Set<String> = ["photo", "photos", "picture", "pictures", "pic", "pics", "image", "images", "shot", "shots"]
    /// Words that join the parts of a query and say nothing about a picture by themselves.
    private static let joiners: Set<String> = [
        "and", "with", "&", "+", "plus", "or", "of", "from", "in", "on", "at", "during", "the", "a", "an", "all", "some", "me", "show",
        "find", "by", "to", "between",
    ]
    /// Only these are trimmed from the ends of what is left, so "at the beach" keeps its "at the".
    private static let edgeJoiners: Set<String> = ["and", "with", "&", "+", "plus", "or", "of", "from", "show", "me", "find", "all", "some", "by"]
    private static let months = [
        "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
    ]
    private static let maxPhraseWords = 4
    private static let years = 1850...2100

    private static func words(_ text: String) -> [String] {
        let separators = CharacterSet(charactersIn: "“”\"(),.!?;:").union(.whitespacesAndNewlines)
        return text.lowercased().components(separatedBy: separators).filter { !$0.isEmpty }
    }

    /// "erin's" is Erin.
    private static func bare(_ word: String) -> String {
        for suffix in ["'s", "’s"] where word.hasSuffix(suffix) {
            return String(word.dropLast(2))
        }
        return word
    }

    private static func isDigits(_ text: Substring) -> Bool {
        !text.isEmpty && text.allSatisfy { $0.isASCII && $0.isNumber }
    }

    private static func monthOf(_ word: String) -> Int? {
        guard word.count >= 3, let index = months.firstIndex(where: { $0.hasPrefix(word) }) else { return nil }
        return index + 1
    }

    private static func yearOf<S: StringProtocol>(_ word: S) -> Int? {
        guard word.count == 4, isDigits(Substring(word)), let year = Int(word), years.contains(year) else { return nil }
        return year
    }

    /// "1990s", "90s" or "'90s".
    private static func decadeOf(_ word: String) -> Int? {
        guard word.hasSuffix("0s") else { return nil }
        var digits = Substring(word.dropLast(2))
        if digits.count == 3, isDigits(digits), let start = Int(digits + "0") {
            return years.contains(start) ? start : nil
        }
        if let first = digits.first, first == "'" || first == "’" { digits = digits.dropFirst() }
        guard digits.count == 1, isDigits(digits), let tens = Int(digits).map({ $0 * 10 }) else { return nil }
        return tens >= 30 ? 1900 + tens : 2000 + tens
    }

    /// "2010-2012", "2010–12".
    private static func rangeOf(_ word: String) -> ClosedRange<Int>? {
        guard let dash = word.firstIndex(where: { $0 == "-" || $0 == "–" }) else { return nil }
        let start = word[..<dash]
        let end = word[word.index(after: dash)...]
        guard let from = yearOf(start), end.count == 2 || end.count == 4, isDigits(end) else { return nil }
        guard let to = yearOf(end.count == 2 ? start.prefix(2) + end : end), to >= from else { return nil }
        return from...to
    }

    private enum Match {
        case person(String)
        case tag(String)
    }

    /// Each phrase that names someone or a tag, to the first thing it names. People win over tags.
    private static func phrases(people: [PersonSummary], tags: [TagEntry]) -> [String: Match] {
        var table: [String: Match] = [:]
        var firstNames: [(String, [String])] = []
        for person in people where !person.name.isEmpty {
            for name in [person.name] + person.aliases {
                let phrase = words(name).joined(separator: " ")
                if !phrase.isEmpty, table[phrase] == nil { table[phrase] = .person(person.id) }
            }
            if let first = words(person.name).first {
                if let index = firstNames.firstIndex(where: { $0.0 == first }) {
                    firstNames[index].1.append(person.id)
                } else {
                    firstNames.append((first, [person.id]))
                }
            }
        }
        // A first name alone is enough when only one person has it.
        for (first, ids) in firstNames where ids.count == 1 && table[first] == nil {
            table[first] = .person(ids[0])
        }
        for tag in tags {
            let phrase = words(tag.name).joined(separator: " ")
            if !phrase.isEmpty, table[phrase] == nil { table[phrase] = .tag(Tags.normalize(tag.name)) }
        }
        return table
    }

    /// Reads a query the way a person means it. "Erin and Dad at the beach 2012"
    /// is Erin and Dad, in 2012, and pictures that look like "at the beach".
    static func parse(_ query: String, people: [PersonSummary], tags: [TagEntry]) -> SearchPlan {
        let tokens = words(String(query.prefix(maxLength)))
        let table = phrases(people: people, tags: tags)
        var plan = SearchPlan()
        // What each token turned out to be: kept for the picture search, or used up.
        var kept = Array(repeating: true, count: tokens.count)
        // Tokens that are part of a name or a tag, so cannot also be a month.
        var claimed = Array(repeating: false, count: tokens.count)
        func use(_ from: Int, _ count: Int) {
            for index in from..<min(from + count, tokens.count) { kept[index] = false }
        }
        func addYears(_ range: ClosedRange<Int>) {
            plan.years = plan.years.map { min($0.lowerBound, range.lowerBound)...max($0.upperBound, range.upperBound) } ?? range
        }

        var i = 0
        while i < tokens.count {
            defer { i += 1 }
            let word = tokens[i]

            var matched = false
            var length = min(maxPhraseWords, tokens.count - i)
            while length >= 1, !matched {
                let phrase = (tokens[i..<(i + length - 1)] + [bare(tokens[i + length - 1])]).joined(separator: " ")
                if let match = table[phrase] {
                    matched = true
                    for index in i..<(i + length) { claimed[index] = true }
                    switch match {
                    case .person(let id):
                        if !plan.people.contains(id) { plan.people.append(id) }
                        use(i, length)
                    case .tag(let tag):
                        // Tags stay in the words, since what a picture looks like says more than whether it was tagged.
                        if !plan.tags.contains(tag) { plan.tags.append(tag) }
                    }
                    i += length - 1
                } else {
                    length -= 1
                }
            }
            if matched { continue }

            if videoWords.contains(word) {
                plan.kind = .video
                use(i, 1)
                continue
            }
            if photoWords.contains(word) {
                if plan.kind == nil { plan.kind = .photo }
                use(i, 1)
                continue
            }
            if let range = rangeOf(word) {
                addYears(range)
                use(i, 1)
                continue
            }
            if let decade = decadeOf(word) {
                addYears(decade...(decade + 9))
                use(i, 1)
                continue
            }
            if let year = yearOf(word) {
                // "2010 to 2012", "2010 through 2012", "2010 - 2012".
                if i + 2 < tokens.count, ["to", "through", "thru", "until", "-", "–", "and"].contains(tokens[i + 1]),
                   let end = yearOf(tokens[i + 2]), end >= year
                {
                    addYears(year...end)
                    use(i, 3)
                    i += 2
                    continue
                }
                addYears(year...year)
                use(i, 1)
                // A month counts only beside its year ("july 2012"), since "july" alone may be the fourth of it.
                if i > 0, kept[i - 1], !claimed[i - 1], let month = monthOf(tokens[i - 1]) {
                    plan.month = month
                    use(i - 1, 1)
                }
            }
        }

        // A month without exactly one year to go with it is too loose to narrow by.
        if plan.month != nil, plan.years.map({ $0.lowerBound != $0.upperBound }) ?? true { plan.month = nil }

        var left = tokens.indices.filter { kept[$0] }.map { tokens[$0] }
        while let first = left.first, edgeJoiners.contains(first) { left.removeFirst() }
        while let last = left.last, edgeJoiners.contains(last) { left.removeLast() }
        plan.text = left.allSatisfy { joiners.contains($0) } ? "" : left.joined(separator: " ")
        return plan
    }

    /// "Photos and videos of Erin and Dad in 2012 that look like “at the beach”".
    static func describe(_ plan: SearchPlan, people: [String: PersonSummary], byTag: Bool, locale: Locale = .current) -> String {
        let names = plan.people.map { people[$0]?.label ?? People.unnamed }
        let who = names.count > 1 ? names.dropLast().joined(separator: ", ") + " and " + names[names.count - 1] : names.first ?? ""
        var when = ""
        if let years = plan.years {
            if years.lowerBound != years.upperBound {
                when = "from \(years.lowerBound) to \(years.upperBound)"
            } else if let month = plan.month {
                var calendar = Calendar(identifier: .gregorian)
                calendar.locale = locale
                when = "in \(calendar.standaloneMonthSymbols[month - 1]) \(years.lowerBound)"
            } else {
                when = "in \(years.lowerBound)"
            }
        }
        let look = byTag ? "tagged \(plan.tags.joined(separator: " and "))" : plan.text.isEmpty ? "" : "that look like “\(plan.text)”"
        let what = plan.kind == .video ? "Videos" : plan.kind == .photo ? "Photos" : "Photos and videos"
        return [what, who.isEmpty ? "" : "of \(who)", when, look].filter { !$0.isEmpty }.joined(separator: " ")
    }
}
