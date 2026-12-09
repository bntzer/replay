import XCTest
@testable import Replay

/// The same cases as `describe('dates')` in `packages/shared/src/shared.test.ts`.
final class DatesTests: XCTestCase {
    private let english = Locale(identifier: "en_US")

    private func date(_ takenAt: String?, _ precision: DatePrecision) -> TakenDate {
        TakenDate(takenAt: takenAt, datePrecision: precision)
    }

    func testPadsMissingPartsAndRecordsThePrecision() {
        XCTAssertEqual(Dates.parseInput("1994"), date("1994-01-01T00:00:00", .year))
        XCTAssertEqual(Dates.parseInput("1994-6"), date("1994-06-01T00:00:00", .month))
        XCTAssertEqual(Dates.parseInput("1994-06-12"), date("1994-06-12T00:00:00", .day))
        XCTAssertEqual(Dates.parseInput("2012-07-04T23:30"), date("2012-07-04T23:30:00", .day))
        XCTAssertEqual(Dates.parseInput("1990s"), date("1990-01-01T00:00:00", .decade))
        XCTAssertEqual(Dates.parseInput("  1994-06-12 9:05:07 "), date("1994-06-12T09:05:07", .day))
    }

    func testRejectsImpossibleDates() {
        XCTAssertNil(Dates.parseInput("1994-02-30"))
        XCTAssertNil(Dates.parseInput("1994-13"))
        XCTAssertNil(Dates.parseInput("94"))
        XCTAssertNil(Dates.parseInput("1995s"))
        XCTAssertNil(Dates.parseInput("1994-06-12 24:00"))
        XCTAssertNil(Dates.parseInput("June 1994"))
        XCTAssertNil(Dates.parseInput(""))
        XCTAssertNotNil(Dates.make(year: 2024, month: 2, day: 29))
        XCTAssertNil(Dates.make(year: 2023, month: 2, day: 29))
        XCTAssertNil(Dates.makeDecade(1994))
    }

    func testFormatsTheShortTileDate() {
        XCTAssertEqual(Dates.formatOSD(date("2019-10-17T13:26:42", .day), locale: english), "Oct 17 2019")
        XCTAssertEqual(Dates.formatOSD(date("1994-12-25T23:59:59", .day), locale: english), "Dec 25 1994")
        XCTAssertEqual(Dates.formatOSD(date("1994-06-01T00:00:00", .month), locale: english), "Jun 1994")
        XCTAssertEqual(Dates.formatOSD(date("1994-01-01T00:00:00", .year), locale: english), "1994")
        XCTAssertEqual(Dates.formatOSD(date("1990-01-01T00:00:00", .decade), locale: english), "1990s")
        XCTAssertEqual(Dates.formatOSD(.undated), "")
    }

    func testFormatsToTheStoredPrecisionWithoutShiftingAcrossTimezones() {
        XCTAssertEqual(Dates.format(date("1994-12-25T23:59:59", .day), locale: english), "December 25, 1994")
        XCTAssertEqual(Dates.format(date("1994-06-01T00:00:00", .month), locale: english), "June 1994")
        XCTAssertEqual(Dates.format(date("1994-01-01T00:00:00", .year), locale: english), "1994")
        XCTAssertEqual(Dates.format(date("1990-01-01T00:00:00", .decade), locale: english), "1990s")
        XCTAssertEqual(Dates.format(.undated), "Undated")
        // A date without a precision, or a malformed one, is shown as undated.
        XCTAssertEqual(Dates.format(date("1994-06-12T15:04:05", .unknown), locale: english), "Undated")
        XCTAssertEqual(Dates.format(date("June 1994", .month), locale: english), "Undated")

        // The system puts a narrow no-break space before "PM".
        let time = Dates.formatTime(date("1994-12-25T15:45:10", .day), locale: english)
        XCTAssertEqual(time?.replacingOccurrences(of: "\u{202F}", with: " "), "3:45 PM")
        XCTAssertNil(Dates.formatTime(date("1994-12-25T00:00:00", .day), locale: english))
        XCTAssertNil(Dates.formatTime(date("1994-12-01T15:45:10", .month), locale: english))

        XCTAssertEqual(Dates.formatDay("1994-06-12T15:04:05", locale: english), "Sunday, June 12")
    }

    func testRoundTripsThroughTheEditBox() throws {
        for input in ["1990s", "1994", "1994-06", "1994-06-12", "1994-06-12 23:30", "1994-06-12 23:30:07"] {
            XCTAssertEqual(Dates.formatInput(try XCTUnwrap(Dates.parseInput(input))), input)
        }
        XCTAssertEqual(Dates.formatInput(.undated), "")
    }

    func testKnowsAConsistentStoredDateFromAnInconsistentOne() {
        XCTAssertTrue(Dates.isValid(.undated))
        XCTAssertTrue(Dates.isValid(date("1994-06-12T10:00:00", .day)))
        XCTAssertTrue(Dates.isValid(date("1990-01-01T00:00:00", .decade)))
        XCTAssertFalse(Dates.isValid(date("1994-01-01T00:00:00", .decade)))
        XCTAssertFalse(Dates.isValid(date(nil, .day)))
        XCTAssertFalse(Dates.isValid(date("1994-06-12T10:00:00", .unknown)))
        XCTAssertFalse(Dates.isValid(date("1994-02-31T10:00:00", .day)))
        XCTAssertFalse(Dates.isValid(date("yesterday", .day)))
    }

    func testFormatsDurationsAndSizes() {
        XCTAssertEqual(Dates.formatDuration(245), "4:05")
        XCTAssertEqual(Dates.formatDuration(3723), "1:02:03")
        XCTAssertEqual(Dates.formatDuration(-3), "0:00")
        XCTAssertEqual(Dates.formatBytes(512), "512 bytes")
        XCTAssertEqual(Dates.formatBytes(1_500_000), "1.5 MB")
        XCTAssertEqual(Dates.formatBytes(340_000_000), "340 MB")
    }
}
