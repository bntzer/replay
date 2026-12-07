import XCTest
@testable import Replay

final class GridLayoutTests: XCTestCase {
    /// Three columns of 100 with gaps of 4.
    private let width: CGFloat = 308

    private func items(_ count: Int, day: String, event: String? = nil) -> [Item] {
        (0..<count).map { index in
            Item(
                id: "\(day)-\(event ?? "")-\(index)",
                takenAt: "\(day)T10:00:\(String(format: "%02d", index))",
                datePrecision: .day,
                bucket: String(day.prefix(7)),
                event: event
            )
        }
    }

    private func loaded(_ key: String, _ items: [Item]) -> GridSection {
        GridSection(
            key: key,
            title: key,
            count: items.count,
            groups: StreamRules.group(items, order: .oldest),
            stamp: 1
        )
    }

    private func waiting(_ key: String, count: Int) -> GridSection {
        GridSection(key: key, title: key, count: count, groups: nil, stamp: 0)
    }

    func testSizesColumnsAsTheWebAppDoes() {
        XCTAssertEqual(GridLayout.columns(forWidth: 320), 3)
        XCTAssertEqual(GridLayout.columns(forWidth: 393), 3)
        XCTAssertEqual(GridLayout.columns(forWidth: 440), 3)
        XCTAssertEqual(GridLayout.columns(forWidth: 600), 5)
        XCTAssertEqual(GridLayout.columns(forWidth: 834), 5)
        XCTAssertEqual(GridLayout.columns(forWidth: 1366), 7)
    }

    func testHasNothingToShowWithoutAWidth() {
        let layout = GridLayout(sections: [waiting("1994-12", count: 9)], width: 0)
        XCTAssertTrue(layout.rows.isEmpty)
        XCTAssertEqual(layout.height, 0)
    }

    func testLaysOutALoadedMonth() {
        let section = loaded("1994-12", items(4, day: "1994-12-24") + items(2, day: "1994-12-25", event: "Christmas"))
        let layout = GridLayout(sections: [section], width: width)

        XCTAssertEqual(layout.columns, 3)
        XCTAssertEqual(layout.tile, 100)
        XCTAssertEqual(layout.rows.map(\.kind), [
            .title(section: 0),
            .caption(section: 0, group: 0),
            .tiles(section: 0, group: 0, items: 0..<3),
            .tiles(section: 0, group: 0, items: 3..<4),
            .caption(section: 0, group: 1),
            .tiles(section: 0, group: 1, items: 0..<2),
        ])
        XCTAssertEqual(layout.height, 60 + 36 + 104 + 104 + 36 + 104)
        XCTAssertEqual(layout.sectionTops, [0])
    }

    func testLeavesOutTheCaptionOfItemsWithNoDayOrEvent() {
        let loose = [Item(id: "a", takenAt: "1994-01-01T00:00:00", datePrecision: .year, bucket: "1994-01")]
        let layout = GridLayout(sections: [loaded("1994-01", loose)], width: width)
        XCTAssertEqual(layout.rows.map(\.kind), [.title(section: 0), .tiles(section: 0, group: 0, items: 0..<1)])
    }

    func testGivesAnUnloadedMonthTheRoomItWillNeed() {
        let layout = GridLayout(sections: [waiting("1994-12", count: 7)], width: width)
        XCTAssertEqual(layout.rows.map(\.kind), [
            .title(section: 0),
            .placeholder(section: 0, cells: 3),
            .placeholder(section: 0, cells: 3),
            .placeholder(section: 0, cells: 1),
        ])
        XCTAssertEqual(layout.height, 60 + 3 * 104)
    }

    func testPutsTheHeaderFirstAndSectionsAfterIt() {
        let sections = [waiting("1994-12", count: 3), waiting("1994-11", count: 4)]
        let layout = GridLayout(sections: sections, width: width, headerHeight: 200)
        XCTAssertEqual(layout.rows.first?.kind, .header)
        XCTAssertEqual(layout.sectionTops, [200, 200 + 60 + 104])
        XCTAssertEqual(layout.height, 200 + 60 + 104 + 60 + 208)
    }

    func testLeavesOutTheTitleOfAnUntitledSection() {
        let section = GridSection(key: "all", title: "", count: 2, groups: nil, stamp: 0)
        let layout = GridLayout(sections: [section], width: width)
        XCTAssertEqual(layout.rows.map(\.kind), [.placeholder(section: 0, cells: 2)])
    }

    func testFindsTheRowsThatShow() {
        let sections = [waiting("1994-12", count: 6), waiting("1994-11", count: 6)]
        let layout = GridLayout(sections: sections, width: width, headerHeight: 100)
        // header 0–100, title 100–160, rows 160–264 and 264–368, title 368–428, rows 428–532 and 532–636.
        XCTAssertEqual(layout.firstRow(endingBelow: 0), 0)
        XCTAssertEqual(layout.firstRow(endingBelow: 100), 1)
        XCTAssertEqual(layout.firstRow(endingBelow: 10_000), layout.rows.count)
        XCTAssertEqual(layout.rows(from: 150, to: 300), 1..<4)
        XCTAssertEqual(layout.rows(from: 0, to: 0), 0..<0)
        XCTAssertEqual(layout.sections(from: 0, to: 300), [0])
        XCTAssertEqual(layout.sections(from: 300, to: 500), [0, 1])
        XCTAssertEqual(layout.sections(from: 0, to: 50), [])
    }

    func testNamesTheSectionAtAHeight() {
        let sections = [waiting("1994-12", count: 6), waiting("1994-11", count: 6)]
        let layout = GridLayout(sections: sections, width: width, headerHeight: 100)
        XCTAssertNil(layout.section(at: 50))
        XCTAssertEqual(layout.section(at: 100), 0)
        XCTAssertEqual(layout.section(at: 367), 0)
        XCTAssertEqual(layout.section(at: 368), 1)
        XCTAssertEqual(layout.section(at: 99_999), 1)
        XCTAssertNil(GridLayout.empty.section(at: 0))
    }

    func testTellsSectionsApartByWhatTheyHold() {
        let before = waiting("1994-12", count: 4)
        let after = loaded("1994-12", items(4, day: "1994-12-24"))
        XCTAssertNotEqual(before.signature, after.signature)
        XCTAssertEqual(before.signature, waiting("1994-12", count: 4).signature)
    }

    func testMarksTheRailWithOneEntryPerYear() {
        let sections = [
            waiting("1995-02", count: 1),
            waiting("1995-01", count: 1),
            waiting("1994-12", count: 1),
            waiting(StreamRules.undatedBucket, count: 1),
        ]
        let marks = RailMark.marks(for: sections.map(\.key))
        XCTAssertEqual(marks.map(\.label), ["1995", "1994", StreamRules.markLabel(of: StreamRules.undatedBucket)])
    }
}
