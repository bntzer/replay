import XCTest
@testable import Replay

/// The same cases as `describe('stream')` in `packages/shared/src/shared.test.ts`.
final class StreamRulesTests: XCTestCase {
    private let english = Locale(identifier: "en_US")

    private func item(_ id: String, _ takenAt: String?, _ precision: DatePrecision, _ event: String? = nil) -> Item {
        Item(id: id, takenAt: takenAt, datePrecision: precision, event: event)
    }

    func testFilesEachItemOnThePageForItsPrecision() {
        XCTAssertEqual(StreamRules.bucket(of: TakenDate(takenAt: "2009-07-04T12:00:00", datePrecision: .day)), "2009-07")
        XCTAssertEqual(StreamRules.bucket(of: TakenDate(takenAt: "2009-07-01T00:00:00", datePrecision: .month)), "2009-07")
        XCTAssertEqual(StreamRules.bucket(of: TakenDate(takenAt: "1997-01-01T00:00:00", datePrecision: .year)), "1997")
        XCTAssertEqual(StreamRules.bucket(of: TakenDate(takenAt: "1990-01-01T00:00:00", datePrecision: .decade)), "1990s")
        XCTAssertEqual(StreamRules.bucket(of: .undated), "undated")
    }

    func testKnowsAPageNameFromAnythingElse() {
        for bucket in ["2009-07", "2009-12", "1997", "1990s", "undated"] {
            XCTAssertTrue(StreamRules.isBucket(bucket), bucket)
        }
        for nonsense in ["nonsense", "2009-13", "2009-00", "2009-7", "1995s", "199", "20090", "", "Undated", "2009-07-04"] {
            XCTAssertFalse(StreamRules.isBucket(nonsense), nonsense)
        }
    }

    func testLabelsPages() {
        XCTAssertEqual(StreamRules.label(of: "2009-07", locale: english), "July 2009")
        XCTAssertEqual(StreamRules.label(of: "1997", locale: english), "1997")
        XCTAssertEqual(StreamRules.label(of: "1990s", locale: english), "1990s")
        XCTAssertEqual(StreamRules.label(of: "undated", locale: english), "Undated")
        XCTAssertEqual(StreamRules.markLabel(of: "2009-07"), "2009")
        XCTAssertEqual(StreamRules.markLabel(of: "1990s"), "1990s")
        XCTAssertEqual(StreamRules.markLabel(of: "undated"), "Undated")
        XCTAssertEqual(StreamRules.year(of: "2009-07"), 2009)
        XCTAssertNil(StreamRules.year(of: "undated"))
    }

    func testOrdersVaguerDatesAheadOfThePreciseOnesTheyContainAndUndatedLast() {
        let buckets = ["undated", "1990-03", "1997", "1990s", "1997-01", "1990", "2009-07"]
        XCTAssertEqual(
            buckets.sorted { StreamRules.compare($0, $1, order: .oldest) < 0 },
            ["1990s", "1990", "1990-03", "1997", "1997-01", "2009-07", "undated"]
        )
        XCTAssertEqual(
            buckets.sorted { StreamRules.compare($0, $1, order: .newest) < 0 },
            ["2009-07", "1997-01", "1997", "1990-03", "1990", "1990s", "undated"]
        )
    }

    func testListsOnlyPagesThatHoldSomething() {
        let summary = MonthsSummary(buckets: ["2009-07": 3, "2009-08": 0, "1997": 2, "nonsense": 4, "undated": 1])
        XCTAssertEqual(StreamRules.listBuckets(summary, order: .newest), [
            BucketCount(bucket: "2009-07", count: 3),
            BucketCount(bucket: "1997", count: 2),
            BucketCount(bucket: "undated", count: 1),
        ])
        XCTAssertEqual(StreamRules.listBuckets(nil, order: .newest), [])
    }

    func testListsOnlyPagesThatHoldSomethingOfTheKindAskedFor() {
        let summary = MonthsSummary(
            buckets: ["2009-07": 3, "2009-08": 2, "1997": 1],
            photos: ["2009-07": 2, "2009-08": 2, "1997": 0],
            videos: ["2009-07": 1, "2009-08": 0, "1997": 1]
        )
        XCTAssertEqual(StreamRules.listBuckets(summary, order: .newest, filter: .photo), [
            BucketCount(bucket: "2009-08", count: 2),
            BucketCount(bucket: "2009-07", count: 2),
        ])
        XCTAssertEqual(StreamRules.listBuckets(summary, order: .newest, filter: .video), [
            BucketCount(bucket: "2009-07", count: 1),
            BucketCount(bucket: "1997", count: 1),
        ])
        XCTAssertEqual(
            StreamRules.listBuckets(summary, order: .newest, filter: .all),
            StreamRules.listBuckets(summary, order: .newest)
        )
    }

    func testFallsBackToTheWholeCountForAPageWhoseSplitByKindDoesNotAddUp() {
        // From before the split was kept, then one video added on a new page.
        let summary = MonthsSummary(buckets: ["2009-07": 5, "2009-08": 1], videos: ["2009-08": 1])
        XCTAssertEqual(StreamRules.listBuckets(summary, order: .newest, filter: .photo), [
            BucketCount(bucket: "2009-07", count: 5),
        ])
        XCTAssertEqual(StreamRules.listBuckets(summary, order: .newest, filter: .video), [
            BucketCount(bucket: "2009-08", count: 1),
            BucketCount(bucket: "2009-07", count: 5),
        ])
    }

    func testReadsTheSummaryDocument() {
        let summary = MonthsSummary(data: [
            "buckets": ["2009-07": NSNumber(value: 3), "odd": "three"],
            "videos": ["2009-07": NSNumber(value: 1)],
        ])
        XCTAssertEqual(summary.buckets, ["2009-07": 3])
        XCTAssertNil(summary.photos)
        XCTAssertEqual(summary.videos, ["2009-07": 1])
        XCTAssertEqual(MonthsSummary(data: [:]), MonthsSummary())
    }

    func testFiltersItemsByKind() {
        XCTAssertTrue(KindFilter.photo.matches(.photo))
        XCTAssertFalse(KindFilter.video.matches(.photo))
        XCTAssertTrue(KindFilter.all.matches(.video))
    }

    func testGroupsAPageByDayAndEvent() {
        let groups = StreamRules.group(
            [
                item("c", "2009-07-04T18:00:00", .day, "Fourth of July"),
                item("a", "2009-07-04T09:00:00", .day, "Fourth of July"),
                item("b", "2009-07-04T12:00:00", .day),
                item("d", "2009-07-12T10:00:00", .day, "Picnic"),
                item("e", "2009-07-01T00:00:00", .month, "Picnic"),
            ],
            order: .oldest
        )
        XCTAssertEqual(groups.map(\.key), ["|Picnic", "2009-07-04|Fourth of July", "2009-07-04|", "2009-07-12|Picnic"])
        XCTAssertEqual(groups.map { $0.items.map(\.id) }, [["e"], ["a", "c"], ["b"], ["d"]])
        XCTAssertEqual(groups[0].date, TakenDate(takenAt: "2009-07-01T00:00:00", datePrecision: .month))
        XCTAssertEqual(groups[1].date, TakenDate(takenAt: "2009-07-04T00:00:00", datePrecision: .day))
        // A month-wide run with an event has a caption. One with neither a day nor an event does not.
        XCTAssertTrue(groups[0].hasCaption)
        XCTAssertFalse(StreamRules.group([item("x", "2009-07-01T00:00:00", .month)], order: .oldest)[0].hasCaption)

        let newest = StreamRules.group(
            [item("a", "2009-07-04T09:00:00", .day), item("b", "2009-07-05T09:00:00", .day)],
            order: .newest
        )
        XCTAssertEqual(newest.map(\.key), ["2009-07-05|", "2009-07-04|"])
    }

    func testSearchesEventNamesAndWhenTheyHappened() throws {
        let events = StreamRules.listEvents(
            EventsSummary(events: [
                "a": .init(name: "Addie school picnic", buckets: ["2009-05": 40]),
                "b": .init(name: "4th of July weekend 09", buckets: ["2009-07": 120, "2009-06": 2]),
                "c": .init(name: "Christmas", buckets: ["2010-12": 80]),
                "d": .init(name: "Emptied out", buckets: ["2010-12": 0]),
            ])
        )
        XCTAssertEqual(events.count, 3)
        XCTAssertEqual(StreamRules.searchEvents(events, query: "PICNIC", locale: english).map(\.name), ["Addie school picnic"])
        XCTAssertEqual(
            StreamRules.searchEvents(events, query: "2009", locale: english).map(\.name),
            ["4th of July weekend 09", "Addie school picnic"]
        )
        XCTAssertEqual(StreamRules.searchEvents(events, query: "christmas 2010", locale: english).count, 1)
        XCTAssertEqual(StreamRules.searchEvents(events, query: "christmas 2009", locale: english).count, 0)
        XCTAssertEqual(StreamRules.searchEvents(events, query: "  ", locale: english).count, 0)

        let july = try XCTUnwrap(events.first { $0.name.hasPrefix("4th") })
        XCTAssertEqual(july.count, 122)
        XCTAssertEqual(july.buckets, ["2009-06", "2009-07"])
        XCTAssertEqual(StreamRules.spanLabel(of: july, locale: english), "June 2009 to July 2009")
    }

    func testReadsTheEventsDocument() {
        let summary = EventsSummary(data: [
            "events": [
                "e1": ["name": "Picnic", "buckets": ["2009-05": NSNumber(value: 4)]],
                "e2": ["buckets": ["2009-05": NSNumber(value: 4)]],
                "e3": "not an event",
            ],
        ])
        XCTAssertEqual(summary.events, ["e1": .init(name: "Picnic", buckets: ["2009-05": 4])])
        XCTAssertEqual(StreamRules.listEvents(nil), [])
    }

    func testFindsPagesByName() {
        let buckets = StreamRules.listBuckets(
            MonthsSummary(buckets: ["2009-07": 3, "2009-08": 5, "2010-07": 1, "1990s": 2]),
            order: .newest
        )
        XCTAssertEqual(StreamRules.searchBuckets(buckets, query: "july", locale: english).map(\.bucket), ["2010-07", "2009-07"])
        XCTAssertEqual(StreamRules.searchBuckets(buckets, query: "july 2009", locale: english).map(\.bucket), ["2009-07"])
        XCTAssertEqual(StreamRules.searchBuckets(buckets, query: "1990s", locale: english).map(\.bucket), ["1990s"])
    }

    func testGivesEventNamesTheSameKeysAsTheServer() {
        XCTAssertEqual(StreamRules.eventKey("Addie school picnic"), StreamRules.eventKey("  addie SCHOOL picnic "))
        XCTAssertNotEqual(StreamRules.eventKey("Addie school picnic"), StreamRules.eventKey("Addie school picnic 2"))
        // Worked out by `eventKey` in `packages/shared/src/model.ts`.
        XCTAssertEqual(StreamRules.eventKey("Addie school picnic"), "e627a2a00e7a13a6d")
        XCTAssertEqual(StreamRules.eventKey("Steve's 40th. /Big one/"), "ed5d3ad6fc1beb46e")
        XCTAssertEqual(StreamRules.eventKey("Noël à Paris 🎄"), "eb54bb283cd3ae80c")
        XCTAssertEqual(StreamRules.eventKey(""), "e488bdcb81aee8d83")
    }
}
