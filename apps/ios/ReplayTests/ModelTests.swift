import XCTest
@testable import Replay

final class ModelTests: XCTestCase {
    private let english = Locale(identifier: "en_US")

    private let document: [String: Any] = [
        "kind": "video",
        "caption": "",
        "event": "Christmas morning",
        "takenAt": "1989-12-25T08:15:00",
        "datePrecision": "day",
        "bucket": "1989-12",
        "durationSec": 14.2,
        "width": 640,
        "height": 480,
        "status": "ready",
        "uploadedBy": NSNull(),
        "sourceHash": "0d9c2fa3d3132cec",
        "original": [
            "key": "l/family0123456789/o/0d9c2fa3d3132cec/original.mpg",
            "bytes": 12_345_678,
            "fileName": "MOV0001.MPG",
            "contentType": "video/mpeg",
        ],
    ]

    func testReadsAVideo() throws {
        let item = try XCTUnwrap(Item(id: "0d9c2fa3d3132cec", data: document))
        XCTAssertEqual(item.kind, .video)
        XCTAssertEqual(item.bucket, "1989-12")
        XCTAssertEqual(item.event, "Christmas morning")
        XCTAssertEqual(item.durationSec, 14.2)
        XCTAssertEqual(item.aspectRatio, 4.0 / 3.0, accuracy: 0.001)
        XCTAssertEqual(item.original.fileName, "MOV0001.MPG")
        XCTAssertEqual(item.original.bytes, 12_345_678)
        XCTAssertNil(item.uploadedBy)
        XCTAssertNil(item.live)
        XCTAssertEqual(item.title, "Christmas morning")
        XCTAssertEqual(Dates.format(item.date, locale: english), "December 25, 1989")

        // A caption names it ahead of the event, and the date does when there is neither.
        XCTAssertEqual(try XCTUnwrap(Item(id: "a", data: document.merging(["caption": " Opening the bike "]) { $1 })).title, "Opening the bike")
        XCTAssertTrue(try XCTUnwrap(Item(id: "b", data: document.merging(["event": NSNull()]) { $1 })).title.contains("1989"))
    }

    func testReadsALivePhoto() throws {
        let photo = document.merging([
            "kind": "photo",
            "durationSec": NSNull(),
            "uploadedBy": "uid-1",
            "live": [
                "durationSec": 2.8,
                "original": ["key": "l/family0123456789/o/0d9c2fa3d3132cec/live.mov", "bytes": 3_000_000, "fileName": "IMG_0001.MOV"],
            ],
        ]) { $1 }
        let item = try XCTUnwrap(Item(id: "0d9c2fa3d3132cec", data: photo))
        XCTAssertEqual(item.kind, .photo)
        XCTAssertTrue(item.isLive)
        XCTAssertEqual(item.live?.durationSec, 2.8)
        XCTAssertEqual(item.live?.original.fileName, "IMG_0001.MOV")
        XCTAssertNil(item.durationSec)
        XCTAssertEqual(item.uploadedBy, "uid-1")
        XCTAssertTrue(item.accessibilityLabel.hasPrefix("Live Photo, "))
    }

    func testLeavesOutWhatItCannotShow() {
        XCTAssertNil(Item(id: "p", data: document.merging(["kind": "audio"]) { $1 }))
        XCTAssertNil(Item(id: "q", data: document.merging(["status": "processing"]) { $1 }))
        XCTAssertNil(Item(id: "r", data: document.merging(["original": NSNull()]) { $1 }))
        XCTAssertNil(Item(id: "x", data: ["caption": "no kind"]))
    }

    func testShowsADateThatDoesNotHoldTogetherAsNoDate() throws {
        let item = try XCTUnwrap(Item(id: "a", data: document.merging(["takenAt": "1989-02-31T00:00:00"]) { $1 }))
        XCTAssertNil(item.takenAt)
        XCTAssertEqual(item.datePrecision, .unknown)
        // It stays on the page it was found on.
        XCTAssertEqual(item.bucket, "1989-12")
        XCTAssertEqual(item.title, "Christmas morning")
    }

    func testResumesOnlyPartlyWatchedVideos() {
        func progress(_ position: Double) -> WatchProgress {
            WatchProgress(positionSec: position, durationSec: 100, updatedAt: nil)
        }
        XCTAssertFalse(progress(5).isResumable)
        XCTAssertTrue(progress(10).isResumable)
        XCTAssertTrue(progress(50).isResumable)
        XCTAssertTrue(progress(94).isResumable)
        XCTAssertFalse(progress(95).isResumable)
        XCTAssertFalse(progress(97).isResumable)
        XCTAssertEqual(progress(25).fractionWatched, 0.25)
    }

    func testFindsTheCodeInAnInviteLink() {
        let code = "oi33D6CgQL2HS7k4moQ8Hs3q"
        XCTAssertEqual(Invite.code(from: code), code)
        XCTAssertEqual(Invite.code(from: "  https://replay.example.com/invite/\(code)\n"), code)
        XCTAssertEqual(Invite.code(from: "https://replay.example.com/invite/\(code)/"), code)
        XCTAssertNil(Invite.code(from: "https://replay.example.com/invite/short"))
        XCTAssertNil(Invite.code(from: ""))
    }

    func testBuildsMediaURLs() {
        let session = MediaSession(token: "1800000000.abc", expiresAt: 1_800_000_000, libraryID: "family0123456789")
        let id = "0d9c2fa3d3132cec"
        let prefix = "/t/1800000000.abc/l/family0123456789/"
        XCTAssertTrue(session.thumbURL(itemID: id).absoluteString.hasSuffix("\(prefix)i/\(id)/thumb.jpg"))
        XCTAssertTrue(session.screenURL(itemID: id).absoluteString.hasSuffix("\(prefix)i/\(id)/screen.jpg"))
        XCTAssertTrue(session.masterURL(itemID: id).absoluteString.hasSuffix("\(prefix)i/\(id)/master.m3u8"))
        XCTAssertTrue(session.liveURL(itemID: id).absoluteString.hasSuffix("\(prefix)i/\(id)/live.mp4"))
        XCTAssertTrue(
            session.originalURL(key: "l/family0123456789/o/\(id)/original.heic").absoluteString
                .hasSuffix("\(prefix)o/\(id)/original.heic")
        )
    }

    func testReadsEveryLibraryAndRoleFromTheClaims() {
        let claims: [String: Any] = ["libs": [
            "smithfamily0001": "member",
            "jonesfamily0001": "owner",
            "adminfamily0001": "admin",
            "Not-A-Library": "member",
            "oddfamily000001": "viewer",
        ]]
        XCTAssertEqual(Membership.all(from: claims), [
            Membership(libraryID: "adminfamily0001", role: .admin),
            Membership(libraryID: "jonesfamily0001", role: .owner),
            Membership(libraryID: "smithfamily0001", role: .member),
        ])
        XCTAssertEqual(Membership.all(from: ["member": true]), [])
        XCTAssertTrue(Role.owner.canAdminister)
        XCTAssertTrue(Role.admin.canAdminister)
        XCTAssertFalse(Role.member.canAdminister)

        XCTAssertEqual(AuthModel.libraryID(from: claims, remembered: nil), "adminfamily0001")
        XCTAssertEqual(AuthModel.libraryID(from: claims, remembered: "smithfamily0001"), "smithfamily0001")
        // One they have since been removed from is not opened.
        XCTAssertEqual(AuthModel.libraryID(from: claims, remembered: "gonefamily00001"), "adminfamily0001")
        XCTAssertNil(AuthModel.libraryID(from: [:], remembered: nil))
    }

    func testNamesMembers() {
        XCTAssertEqual(LibraryModel.memberName(from: ["displayName": "Grandma Jo", "email": "jo@example.com"]), "Grandma Jo")
        XCTAssertEqual(LibraryModel.memberName(from: ["displayName": NSNull(), "email": "jo@example.com"]), "jo")
        XCTAssertEqual(LibraryModel.memberName(from: ["displayName": ""]), "A family member")
    }

    func testAsksForItemsThirtyAtATime() {
        let chunks = LibraryModel.chunks(of: Array(0..<65), size: LibraryModel.inLimit)
        XCTAssertEqual(chunks.map(\.count), [30, 30, 5])
        XCTAssertEqual(chunks.flatMap { $0 }, Array(0..<65))
        XCTAssertEqual(LibraryModel.chunks(of: [Int](), size: 30).count, 0)
    }
}
