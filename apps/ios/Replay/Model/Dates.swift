import Foundation

// Swift versions of the date rules in `packages/shared/src/dates.ts`. The two are
// kept in step by `ReplayTests/DatesTests.swift`, which repeats the shared tests.

/// How much of the date something was taken is known.
enum DatePrecision: String {
    case day, month, year, decade, unknown
}

/// When something was taken, as it is stored: wall-clock `YYYY-MM-DDTHH:mm:ss` with no
/// timezone, and how much of that is real. Parts finer than the precision are padding.
struct TakenDate: Equatable {
    var takenAt: String?
    var datePrecision: DatePrecision

    static let undated = TakenDate(takenAt: nil, datePrecision: .unknown)
}

struct DateParts: Equatable {
    let year: Int
    let month: Int
    let day: Int
}

enum Dates {
    // MARK: Reading

    /// The year, month and day of a stored date. Nil unless it is exactly `YYYY-MM-DDTHH:mm:ss`.
    static func parts(of takenAt: String?) -> DateParts? {
        guard let takenAt else { return nil }
        let bytes = Array(takenAt.utf8)
        guard bytes.count == 19 else { return nil }
        for (index, byte) in bytes.enumerated() {
            switch index {
            case 4, 7: if byte != UInt8(ascii: "-") { return nil }
            case 10: if byte != UInt8(ascii: "T") { return nil }
            case 13, 16: if byte != UInt8(ascii: ":") { return nil }
            default: if !(UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte) { return nil }
            }
        }
        func number(_ range: Range<Int>) -> Int {
            bytes[range].reduce(0) { $0 * 10 + Int($1 - UInt8(ascii: "0")) }
        }
        return DateParts(year: number(0..<4), month: number(5..<7), day: number(8..<10))
    }

    static func isDated(_ date: TakenDate) -> Bool {
        date.datePrecision != .unknown && parts(of: date.takenAt) != nil
    }

    private static func isValid(year: Int, month: Int, day: Int) -> Bool {
        guard (1880...2200).contains(year), (1...12).contains(month), day >= 1 else { return false }
        let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
        let lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        return day <= lengths[month - 1]
    }

    /// Whether a stored date is internally consistent.
    static func isValid(_ date: TakenDate) -> Bool {
        if date.datePrecision == .unknown { return date.takenAt == nil }
        guard let parts = parts(of: date.takenAt), isValid(year: parts.year, month: parts.month, day: parts.day) else {
            return false
        }
        if date.datePrecision == .decade { return parts.year % 10 == 0 }
        return true
    }

    // MARK: Making

    private static func pad(_ value: Int, _ length: Int = 2) -> String {
        let text = String(value)
        return String(repeating: "0", count: max(0, length - text.count)) + text
    }

    /// Builds the stored form from whichever parts are known. Nil for impossible dates.
    static func make(
        year: Int,
        month: Int? = nil,
        day: Int? = nil,
        time: (hour: Int, minute: Int, second: Int)? = nil
    ) -> TakenDate? {
        guard isValid(year: year, month: month ?? 1, day: day ?? 1) else { return nil }
        guard let month else {
            return TakenDate(takenAt: "\(pad(year, 4))-01-01T00:00:00", datePrecision: .year)
        }
        guard let day else {
            return TakenDate(takenAt: "\(pad(year, 4))-\(pad(month))-01T00:00:00", datePrecision: .month)
        }
        let (hour, minute, second) = time ?? (0, 0, 0)
        if hour > 23 || minute > 59 || second > 59 { return nil }
        return TakenDate(
            takenAt: "\(pad(year, 4))-\(pad(month))-\(pad(day))T\(pad(hour)):\(pad(minute)):\(pad(second))",
            datePrecision: .day
        )
    }

    /// "Some time in the 1990s". `decade` is its first year.
    static func makeDecade(_ decade: Int) -> TakenDate? {
        guard decade % 10 == 0, isValid(year: decade, month: 1, day: 1) else { return nil }
        return TakenDate(takenAt: "\(pad(decade, 4))-01-01T00:00:00", datePrecision: .decade)
    }

    /// Parses `1990s`, `YYYY`, `YYYY-MM`, `YYYY-MM-DD` or `YYYY-MM-DD HH:mm[:ss]`, as typed by a person.
    static func parseInput(_ input: String) -> TakenDate? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)

        let decadePattern = #/(\d{3}0)[sS]/#.asciiOnlyDigits()
        if let match = text.wholeMatch(of: decadePattern), let decade = Int(match.1) {
            return makeDecade(decade)
        }

        let pattern = #/(\d{4})(?:-(\d{1,2})(?:-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?)?)?/#.asciiOnlyDigits()
        guard let match = text.wholeMatch(of: pattern), let year = Int(match.1) else { return nil }
        let (_, _, month, day, hour, minute, second) = match.output
        var time: (hour: Int, minute: Int, second: Int)?
        if let hour, let minute, let h = Int(hour), let m = Int(minute) {
            time = (h, m, second.flatMap { Int($0) } ?? 0)
        }
        return make(year: year, month: month.flatMap { Int($0) }, day: day.flatMap { Int($0) }, time: time)
    }

    // MARK: Showing

    /// The reverse of `parseInput`, for filling an edit box.
    static func formatInput(_ date: TakenDate) -> String {
        guard let parts = parts(of: date.takenAt), let takenAt = date.takenAt else { return "" }
        switch date.datePrecision {
        case .unknown: return ""
        case .decade: return "\(parts.year)s"
        case .year: return String(parts.year)
        case .month: return "\(parts.year)-\(pad(parts.month))"
        case .day:
            let day = "\(parts.year)-\(pad(parts.month))-\(pad(parts.day))"
            let time = String(takenAt.dropFirst(11))
            if time == "00:00:00" { return day }
            // The seconds are kept unless there are none, so saving an edit does not shuffle photos taken in the same minute.
            return "\(day) \(time.hasSuffix(":00") ? String(time.prefix(5)) : time)"
        }
    }

    /// "June 12, 1994", "June 1994", "1994", "1990s" or "Undated".
    static func format(_ date: TakenDate, locale: Locale = .current) -> String {
        guard let parts = parts(of: date.takenAt) else { return "Undated" }
        switch date.datePrecision {
        case .unknown: return "Undated"
        case .decade: return "\(parts.year)s"
        case .year: return String(parts.year)
        case .month, .day:
            guard let moment = utc(year: parts.year, month: parts.month, day: parts.day) else { return String(parts.year) }
            return formatter(date.datePrecision == .day ? "MMMMdyyyy" : "MMMMyyyy", locale).string(from: moment)
        }
    }

    /// "Oct 17 2019", "Oct 2019", "1994", "1990s", or nothing when undated: the short date burned
    /// into the corner of a tile, the way a camcorder stamped it.
    static func formatOSD(_ date: TakenDate, locale: Locale = .current) -> String {
        guard let parts = parts(of: date.takenAt) else { return "" }
        switch date.datePrecision {
        case .unknown: return ""
        case .decade: return "\(parts.year)s"
        case .year: return String(parts.year)
        case .month, .day:
            guard let moment = utc(year: parts.year, month: parts.month, day: parts.day) else { return String(parts.year) }
            return formatter(date.datePrecision == .day ? "MMMdyyyy" : "MMMyyyy", locale)
                .string(from: moment)
                .replacingOccurrences(of: ",", with: "")
        }
    }

    /// "3:45 PM", or nil when the time of day is not known.
    static func formatTime(_ date: TakenDate, locale: Locale = .current) -> String? {
        guard date.datePrecision == .day, let takenAt = date.takenAt, parts(of: takenAt) != nil,
              !takenAt.hasSuffix("T00:00:00")
        else { return nil }
        let clock = takenAt.dropFirst(11).split(separator: ":").compactMap { Int($0) }
        guard clock.count == 3, let moment = utc(year: 2000, month: 1, day: 1, hour: clock[0], minute: clock[1]) else {
            return nil
        }
        return formatter("jmm", locale).string(from: moment)
    }

    /// "Friday, June 12". For captions under a heading that already gives the month and year.
    static func formatDay(_ takenAt: String, locale: Locale = .current) -> String {
        guard let parts = parts(of: takenAt), let moment = utc(year: parts.year, month: parts.month, day: parts.day) else {
            return ""
        }
        return formatter("EEEEMMMMd", locale).string(from: moment)
    }

    /// "1:02:03" or "4:05".
    static func formatDuration(_ totalSeconds: Double) -> String {
        let seconds = totalSeconds.isFinite ? max(0, Int(totalSeconds.rounded())) : 0
        let (h, m, s) = (seconds / 3600, (seconds % 3600) / 60, seconds % 60)
        return h > 0 ? "\(h):\(pad(m)):\(pad(s))" : "\(m):\(pad(s))"
    }

    /// "1.2 GB", "340 MB".
    static func formatBytes(_ bytes: Int64) -> String {
        let units = ["bytes", "KB", "MB", "GB", "TB"]
        var value = Double(max(0, bytes))
        var unit = 0
        while value >= 1000, unit < units.count - 1 {
            value /= 1000
            unit += 1
        }
        let number = unit == 0 || value >= 100 ? String(Int(value.rounded())) : String(format: "%.1f", value)
        return "\(number) \(units[unit])"
    }

    // MARK: Helpers

    private static let utcCalendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }()

    /// Stored dates are wall-clock times, so they are shown as UTC to stop them shifting with the phone's timezone.
    private static func utc(year: Int, month: Int, day: Int, hour: Int = 0, minute: Int = 0) -> Date? {
        utcCalendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))
    }

    /// Building a formatter is slow, and the grid asks for thousands of dates.
    private static let formatters = NSCache<NSString, DateFormatter>()

    private static func formatter(_ template: String, _ locale: Locale) -> DateFormatter {
        let key = "\(template)|\(locale.identifier)" as NSString
        if let cached = formatters.object(forKey: key) { return cached }
        let formatter = DateFormatter()
        formatter.calendar = utcCalendar
        formatter.timeZone = .gmt
        formatter.locale = locale
        formatter.setLocalizedDateFormatFromTemplate(template)
        formatters.setObject(formatter, forKey: key)
        return formatter
    }
}
