import XCTest
@testable import Replay

/// The same cases as `packages/shared/src/search.test.ts`, so the two parsers stay in step.
final class SearchQueryTests: XCTestCase {
    private let people = [
        PersonSummary(id: "erin000000000000", name: "Erin Smith", count: 10),
        PersonSummary(id: "dad0000000000000", name: "Steve Smith", aliases: ["Dad"], count: 10),
        PersonSummary(id: "grandma000000000", name: "Joan Smith", aliases: ["Grandma", "Nana"], count: 10),
        PersonSummary(id: "jo10000000000000", name: "Jo Bloggs", count: 10),
        PersonSummary(id: "jo20000000000000", name: "Jo Blythe", count: 10),
        PersonSummary(id: "unnamed000000000", name: "", count: 10),
    ]
    private let tags = ["beach", "fourth of july", "birthday", "candles", "christmas"].map {
        TagEntry(key: $0.replacingOccurrences(of: " ", with: "_"), name: $0, count: 5)
    }

    private func parse(_ query: String) -> SearchPlan {
        SearchQuery.parse(query, people: people, tags: tags)
    }

    func testPicksOutPeopleAYearAndWhatIsLeft() {
        XCTAssertEqual(
            parse("Erin and Dad at the beach 2012"),
            SearchPlan(people: ["erin000000000000", "dad0000000000000"], tags: ["beach"], kind: nil, years: 2012...2012, month: nil, text: "at the beach")
        )
    }

    func testKnowsPeopleByFullNameAliasPossessiveAndAnOnlyFirstName() {
        XCTAssertEqual(parse("grandma's birthday").people, ["grandma000000000"])
        XCTAssertEqual(parse("nana").people, ["grandma000000000"])
        XCTAssertEqual(parse("joan smith").people, ["grandma000000000"])
        XCTAssertEqual(parse("erin").people, ["erin000000000000"])
        // Two people called Jo: a first name is not enough.
        XCTAssertEqual(parse("jo").people, [])
        XCTAssertEqual(parse("jo blythe").people, ["jo20000000000000"])
    }

    func testLeavesNothingToLookForWhenOnlyPeopleAndDatesAreNamed() {
        let plan = parse("Erin with Dad in the 1990s")
        XCTAssertEqual(plan.text, "")
        XCTAssertEqual(plan.years, 1990...1999)
        XCTAssertTrue(plan.narrows)
        XCTAssertFalse(parse("2012").narrows)
    }

    func testReadsYearRangesDecadesAndAMonthBesideItsYear() {
        XCTAssertEqual(parse("2010-2012").years, 2010...2012)
        XCTAssertEqual(parse("2010-12").years, 2010...2012)
        XCTAssertEqual(parse("2006 to 2008").years, 2006...2008)
        XCTAssertEqual(parse("'90s").years, 1990...1999)
        XCTAssertEqual(parse("80s").years, 1980...1989)
        let july = parse("july 2009")
        XCTAssertEqual(july.years, 2009...2009)
        XCTAssertEqual(july.month, 7)
        XCTAssertEqual(july.text, "")
        XCTAssertEqual(parse("dec 2009").month, 12)
        // A month alone is not a date: it may be part of what is in the picture.
        let alone = parse("july")
        XCTAssertNil(alone.month)
        XCTAssertNil(alone.years)
        XCTAssertEqual(alone.text, "july")
    }

    func testMatchesTheLongestTagFirst() {
        let plan = parse("fourth of july 2010")
        XCTAssertEqual(plan.tags, ["fourth of july"])
        XCTAssertNil(plan.month)
        XCTAssertEqual(plan.years, 2010...2010)
        XCTAssertEqual(plan.text, "fourth of july")
    }

    func testReadsVideosAndPhotosAsTheKind() {
        let videos = parse("christmas videos")
        XCTAssertEqual(videos.kind, .video)
        XCTAssertEqual(videos.tags, ["christmas"])
        XCTAssertEqual(videos.text, "christmas")
        let photos = parse("photos of erin")
        XCTAssertEqual(photos.kind, .photo)
        XCTAssertEqual(photos.people, ["erin000000000000"])
        XCTAssertEqual(photos.text, "")
    }

    func testKeepsWordsThatNameNothing() {
        let plan = parse("Erin blowing out candles")
        XCTAssertEqual(plan.people, ["erin000000000000"])
        XCTAssertEqual(plan.tags, ["candles"])
        XCTAssertEqual(plan.text, "blowing out candles")
        XCTAssertEqual(parse("a red bicycle"), SearchPlan(text: "a red bicycle"))
    }

    func testDescribesWhatWasAskedFor() {
        let byID = Dictionary(uniqueKeysWithValues: people.map { ($0.id, $0) })
        let english = Locale(identifier: "en_US")
        XCTAssertEqual(
            SearchQuery.describe(parse("Erin and Dad at the beach 2012"), people: byID, byTag: false, locale: english),
            "Photos and videos of Erin Smith and Steve Smith in 2012 that look like “at the beach”"
        )
        XCTAssertEqual(SearchQuery.describe(parse("christmas videos july 2009"), people: byID, byTag: true, locale: english), "Videos in July 2009 tagged christmas")
    }
}

final class PeopleTests: XCTestCase {
    func testListsNamedPeopleByNameThenGroupsBiggestFirst() {
        let people = People.read([
            "people": [
                "b": ["name": "Zoe", "count": 3, "coverFaceId": "0000000000000001-0"],
                "a": ["name": "Adam", "count": 1],
                "c": ["name": "", "count": 9],
                "d": ["name": "", "count": 20],
                "e": ["name": "Stranger", "count": 4, "hidden": true],
                "f": ["name": "Gone", "count": 0],
            ],
        ])
        XCTAssertEqual(People.list(people).map(\.id), ["a", "b", "d", "c"])
        XCTAssertEqual(People.list(people, hidden: true).map(\.id), ["a", "e", "b", "d", "c"])
        XCTAssertEqual(people["b"]?.coverFaceID, "0000000000000001-0")
        XCTAssertEqual(people["c"]?.label, People.unnamed)
    }

    func testFindsPeopleByEveryWordOfANameOrAnotherName() {
        let people = [
            PersonSummary(id: "a", name: "Joan Smith", aliases: ["Nana"], count: 1),
            PersonSummary(id: "b", name: "Erin Smith", count: 1),
            PersonSummary(id: "c", name: "", count: 1),
        ]
        XCTAssertEqual(People.search(people, query: "smith").map(\.id), ["a", "b"])
        XCTAssertEqual(People.search(people, query: "na").map(\.id), ["a"])
        XCTAssertEqual(People.search(people, query: "erin smi").map(\.id), ["b"])
        XCTAssertEqual(People.search(people, query: "  "), [])
    }

    func testReadsTagsMostUsedFirst() {
        let tags = Tags.read(["tags": ["beach": ["name": "beach", "count": 3], "dog": ["name": "dog", "count": 8], "old": ["name": "old", "count": 0]]])
        XCTAssertEqual(tags.map(\.name), ["dog", "beach"])
        XCTAssertEqual(Tags.normalize("  Fourth   of JULY "), "fourth of july")
        XCTAssertEqual(Tags.search(tags, query: "Beaches").map(\.name), ["beach"])
        XCTAssertEqual(Tags.search(tags, query: "sand").map(\.name), [])
        XCTAssertEqual(Tags.search(tags, query: "bea").map(\.name), ["beach"])
    }

    func testReadsAFaceAndLeavesOutOnesSaidNotToBeFaces() throws {
        let data: [String: Any] = [
            "itemId": "0d9c2fa3d3132cec",
            "kind": "video",
            "box": [0.1, 0.2, 0.3, 0.4],
            "personId": "erin000000000000",
            "assignedBy": "auto",
            "seenAt": [42, 12, 300],
            "frameSec": 42,
            "ignored": false,
        ]
        let face = try XCTUnwrap(Face(id: "0d9c2fa3d3132cec-1", data: data))
        XCTAssertEqual(face.box, CGRect(x: 0.1, y: 0.2, width: 0.3, height: 0.4))
        XCTAssertTrue(face.isUnsure)
        XCTAssertEqual(face.firstSeen, 12)
        XCTAssertNil(Face(id: "x", data: data.merging(["ignored": true]) { $1 }))
    }

    func testReadsWhoIsInAnItemAndWhatIsInIt() throws {
        let item = try XCTUnwrap(Item(id: "a", data: [
            "kind": "photo",
            "status": "ready",
            "people": ["erin000000000000"],
            "tags": ["beach"],
            "original": ["key": "l/x/o/a/original.jpg"],
        ]))
        XCTAssertEqual(item.people, ["erin000000000000"])
        XCTAssertEqual(item.tags, ["beach"])
    }

    func testAddressesAFacePictureByItsItem() {
        let session = MediaSession(token: "t", expiresAt: 0, libraryID: "family01")
        XCTAssertTrue(session.faceURL(faceID: "0d9c2fa3d3132cec-1a").absoluteString.hasSuffix("/t/t/l/family01/i/0d9c2fa3d3132cec/face-1a.jpg"))
    }

    func testFitsTheBoxesToThePhotoAsShown() {
        XCTAssertEqual(FaceLayer.fitted(aspect: 2, in: CGSize(width: 400, height: 400)), CGRect(x: 0, y: 100, width: 400, height: 200))
        XCTAssertEqual(FaceLayer.fitted(aspect: 0.5, in: CGSize(width: 400, height: 400)), CGRect(x: 100, y: 0, width: 200, height: 400))
    }
}
