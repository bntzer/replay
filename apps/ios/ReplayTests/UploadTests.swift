import XCTest
@testable import Replay

final class UploadTests: XCTestCase {
    private let mib: Int64 = 1024 * 1024
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func job(
        _ id: String,
        phase: UploadJob.Phase = .waiting,
        bytes: Int64 = 1000,
        live: Int64? = nil,
        uploadID: String? = nil,
        failure: String? = nil,
        final: Bool = false
    ) -> UploadJob {
        var main = StagedFile(fileName: "\(id).HEIC", bytes: bytes)
        main.uploadID = uploadID
        return UploadJob(
            id: id,
            uid: "alice",
            libraryID: "family0123456789",
            main: main,
            live: live.map { StagedFile(fileName: "\(id).MOV", bytes: $0) },
            lastModifiedMs: nil,
            phase: phase,
            failure: failure,
            final: final
        )
    }

    private func record(_ status: String, age: TimeInterval = 5, created: TimeInterval = 100, failure: String? = nil) -> UploadRecord {
        UploadRecord(
            fileName: "\(status).jpg",
            bytes: 2000,
            status: status,
            failure: failure,
            createdAt: now.addingTimeInterval(-created),
            updatedAt: now.addingTimeInterval(-age)
        )
    }

    private func entries(_ jobs: [UploadJob] = [], _ records: [String: UploadRecord] = [:], progress: Double = 0) -> [UploadEntry] {
        UploadRules.entries(jobs: jobs, progress: { _ in progress }, records: records, now: now)
    }

    // MARK: What the library accepts, as `packages/shared/src/media.ts` has it

    func testTellsPhotosFromVideosByName() {
        XCTAssertEqual(MediaTypes.kind(of: "IMG_0001.HEIC"), .photo)
        XCTAssertEqual(MediaTypes.kind(of: "holiday.jpeg"), .photo)
        XCTAssertEqual(MediaTypes.kind(of: "IMG_0001.MOV"), .video)
        XCTAssertEqual(MediaTypes.kind(of: "tape.m2ts"), .video)
        XCTAssertNil(MediaTypes.kind(of: "taxes.pdf"))
        XCTAssertNil(MediaTypes.kind(of: "README"))
        // A name that is nothing but an extension has none.
        XCTAssertNil(MediaTypes.kind(of: ".jpg"))
        XCTAssertEqual(MediaTypes.fileExtension(of: "a/b.c/IMG.JPG"), "jpg")
        XCTAssertEqual(MediaTypes.fileExtension(of: "a/b.c/IMG"), "")

        XCTAssertEqual(MediaTypes.contentType(of: "IMG_0001.HEIC"), "image/heic")
        XCTAssertEqual(MediaTypes.contentType(of: "IMG_0001.MOV"), "video/quicktime")
        XCTAssertEqual(MediaTypes.contentType(of: "taxes.pdf"), "application/octet-stream")
    }

    func testRefusesWhatTheServerWould() {
        XCTAssertNil(MediaTypes.refusal(fileName: "a.jpg", bytes: 10))
        XCTAssertEqual(MediaTypes.refusal(fileName: "taxes.pdf", bytes: 10), "Only photos and videos can be added.")
        XCTAssertEqual(MediaTypes.refusal(fileName: "a.jpg", bytes: 0), "This file is empty.")
        XCTAssertEqual(MediaTypes.refusal(fileName: "a.jpg", bytes: 200 * mib + 1), "This photo is too large to add.")
        XCTAssertNil(MediaTypes.refusal(fileName: "a.jpg", bytes: 200 * mib))
        XCTAssertNil(MediaTypes.refusal(fileName: "a.mp4", bytes: 4096 * mib))
        XCTAssertEqual(MediaTypes.refusal(fileName: "a.mp4", bytes: 4096 * mib + 1), "This video is too large to add here (the limit is 4 GB).")
        XCTAssertEqual(MediaTypes.refusal(fileName: String(repeating: "x", count: 252) + ".jpg", bytes: 10), "This file has too long a name.")
        XCTAssertNil(MediaTypes.refusal(fileName: String(repeating: "x", count: 251) + ".jpg", bytes: 10))
    }

    // MARK: Parts

    func testSplitsAFileIntoPartsOfSixteenMebibytes() {
        XCTAssertEqual(UploadMath.partCount(bytes: 1), 1)
        XCTAssertEqual(UploadMath.partCount(bytes: 16 * mib), 1)
        XCTAssertEqual(UploadMath.partCount(bytes: 16 * mib + 1), 2)
        XCTAssertEqual(UploadMath.partCount(bytes: 4096 * mib), 256)

        let bytes = 40 * mib
        XCTAssertEqual(UploadMath.partLength(1, of: bytes), 16 * mib)
        XCTAssertEqual(UploadMath.partLength(2, of: bytes), 16 * mib)
        XCTAssertEqual(UploadMath.partLength(3, of: bytes), 8 * mib)
        XCTAssertEqual(UploadMath.partLength(0, of: bytes), 0)
        XCTAssertEqual(UploadMath.partLength(4, of: bytes), 0)
        // A file that fills its last part exactly.
        XCTAssertEqual(UploadMath.partLength(2, of: 32 * mib), 16 * mib)
    }

    func testAFileKnowsWhatHasArrived() {
        var file = StagedFile(fileName: "tape.mp4", bytes: 40 * mib)
        XCTAssertEqual(file.partCount, 3)
        XCTAssertEqual(file.missingParts, [1, 2, 3])
        XCTAssertEqual(file.arrivedBytes, 0)

        file.uploadID = "ABCDEFGHJKLMNPQRSTUV"
        file.ticket = "ticket"
        file.parts[3] = "c"
        file.parts[1] = "a"
        XCTAssertEqual(file.missingParts, [2])
        XCTAssertEqual(file.arrivedBytes, 24 * mib)

        file.assembled = true
        file.reset()
        XCTAssertEqual(file, StagedFile(fileName: "tape.mp4", bytes: 40 * mib))
    }

    func testAJobCoversBothFilesOfALivePhoto() throws {
        var pair = job("IMG_0012", bytes: 1000, live: 3000)
        XCTAssertEqual(pair.slots, [.main, .live])
        XCTAssertEqual(pair.totalBytes, 4000)
        XCTAssertFalse(pair.allPartsArrived)

        pair[.main]?.parts[1] = "a"
        XCTAssertFalse(pair.allPartsArrived)
        pair[.live]?.parts[1] = "b"
        XCTAssertTrue(pair.allPartsArrived)
        XCTAssertEqual(pair.arrivedBytes, 4000)
        XCTAssertEqual(pair[.live]?.fileName, "IMG_0012.MOV")

        let still = job("IMG_0013")
        XCTAssertEqual(still.slots, [.main])
        XCTAssertNil(still[.live])

        // What is saved to disk comes back as it was.
        let saved = try JSONEncoder().encode([pair, still])
        XCTAssertEqual(try JSONDecoder().decode([UploadJob].self, from: saved), [pair, still])
    }

    func testAPartIsLabelledWithItsJobFileNumberAndUpload() {
        let ref = PartRef(jobID: "local-1", slot: .live, number: 12, uploadID: "ABCDEFGHJKLMNPQRSTUV")
        XCTAssertEqual(ref.text, "local-1|live|12|ABCDEFGHJKLMNPQRSTUV")
        XCTAssertEqual(PartRef(text: ref.text), ref)

        for text in [nil, "", "local-1|live|12", "local-1|clip|12|ABC", "local-1|main|0|ABC", "local-1|main|x|ABC", "|main|1|ABC", "local-1|main|1|"] {
            XCTAssertNil(PartRef(text: text), text ?? "nil")
        }
    }

    // MARK: Staging

    func testStagesAFileAsParts() throws {
        let scratch = FileManager.default.temporaryDirectory.appending(path: "upload-tests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        let jobs = ["test-a", "test-b", "test-c"]
        defer {
            try? FileManager.default.removeItem(at: scratch)
            jobs.forEach { UploadStaging.remove(jobID: $0) }
        }
        let read = { (job: String, number: Int) in try? Data(contentsOf: UploadStaging.partURL(jobID: job, slot: .main, number: number)) }

        // Two full parts and what is left over.
        let bytes = Data((0..<40).map { UInt8($0) })
        let source = scratch.appending(path: "a.bin")
        try bytes.write(to: source)
        XCTAssertEqual(try UploadStaging.split(source, jobID: "test-a", slot: .main, partBytes: 16), 40)
        XCTAssertEqual(read("test-a", 1), bytes[0..<16])
        XCTAssertEqual(read("test-a", 2), bytes[16..<32])
        XCTAssertEqual(read("test-a", 3), bytes[32..<40])
        XCTAssertNil(read("test-a", 4))

        // A file that fills its last part leaves no empty one after it.
        try bytes[0..<32].write(to: source)
        XCTAssertEqual(try UploadStaging.split(source, jobID: "test-b", slot: .main, partBytes: 16), 32)
        XCTAssertEqual(read("test-b", 2), bytes[16..<32])
        XCTAssertNil(read("test-b", 3))

        // The clip of a Live Photo is staged beside its still.
        XCTAssertEqual(try UploadStaging.split(source, jobID: "test-b", slot: .live, partBytes: 100), 32)
        XCTAssertEqual(try Data(contentsOf: UploadStaging.partURL(jobID: "test-b", slot: .live, number: 1)), bytes[0..<32])

        try Data().write(to: source)
        XCTAssertEqual(try UploadStaging.split(source, jobID: "test-c", slot: .main, partBytes: 16), 0)
        XCTAssertThrowsError(try UploadStaging.split(scratch.appending(path: "missing.bin"), jobID: "test-c", slot: .main))

        UploadStaging.remove(jobID: "test-a")
        XCTAssertNil(read("test-a", 1))
    }

    // MARK: How sending a part ended

    func testReadsTheReceiptForAPart() throws {
        let url = try XCTUnwrap(URL(string: "https://media.example.com/l/family0123456789/uploads/ABCDEFGHJKLMNPQRSTUV/parts/1"))
        let response = { (status: Int, headers: [String: String]) in
            HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
        }
        let json = { (text: String) in Data(text.utf8) }

        // The header is enough, which matters when the app is woken with no body to read.
        XCTAssertEqual(UploadTransport.outcome(response: response(200, ["X-Part-ETag": "abc"]), body: nil, error: nil), .arrived(etag: "abc"))
        XCTAssertEqual(
            UploadTransport.outcome(response: response(200, [:]), body: json(#"{"partNumber":1,"etag":"def"}"#), error: nil),
            .arrived(etag: "def")
        )
        // An answer with no receipt in it is no use.
        XCTAssertEqual(UploadTransport.outcome(response: response(200, [:]), body: json("ok"), error: nil), .dropped)

        XCTAssertEqual(
            UploadTransport.outcome(response: response(401, [:]), body: json(#"{"error":"ticket_expired","message":"Sign in again."}"#), error: nil),
            .refused(status: 401, code: "ticket_expired")
        )
        XCTAssertEqual(UploadTransport.outcome(response: response(503, [:]), body: nil, error: nil), .refused(status: 503, code: nil))

        XCTAssertEqual(UploadTransport.outcome(response: nil, body: nil, error: URLError(.cancelled)), .cancelled)
        XCTAssertEqual(UploadTransport.outcome(response: nil, body: nil, error: URLError(.networkConnectionLost)), .dropped)
        XCTAssertEqual(UploadTransport.outcome(response: nil, body: nil, error: nil), .dropped)
    }

    // MARK: The list, as `apps/web/src/upload/UploadProvider.tsx` builds it

    func testShowsThisPhonesUploadsByHowFarTheyHaveGot() {
        let list = entries(
            [
                job("a", phase: .waiting),
                job("b", phase: .starting),
                job("c", phase: .sending, bytes: 1000, live: 500),
                job("d", phase: .finishing),
                job("e", phase: .failed, failure: "The upload was interrupted."),
                job("f", phase: .failed, failure: "This file is empty.", final: true),
            ],
            progress: 0.4
        )
        XCTAssertEqual(list.map(\.key), ["a", "b", "c", "d", "e", "f"])
        XCTAssertEqual(list.map(\.state), [.waiting, .uploading, .uploading, .uploading, .failed, .failed])
        XCTAssertEqual(list.map(\.progress), [0, 0.4, 0.4, 0.4, 0, 0])
        XCTAssertEqual(list.map(\.canRetry), [true, true, true, true, true, false])
        XCTAssertEqual(list[2].fileName, "c.HEIC")
        // Both files of a Live Photo count towards its size.
        XCTAssertEqual(list[2].bytes, 1500)
        XCTAssertEqual(list[4].failure, "The upload was interrupted.")
    }

    func testFollowsTheServerOnceAnUploadHasLeftThePhone() {
        let list = entries([], [
            "u1": record("uploaded", created: 10),
            "u2": record("processing", created: 20),
            "u3": record("ready", created: 30),
            "u4": record("duplicate", created: 40),
            "u5": record("failed", created: 50, failure: "This file could not be read as a photo."),
        ])
        // The newest first.
        XCTAssertEqual(list.map(\.key), ["u1", "u2", "u3", "u4", "u5"])
        XCTAssertEqual(list.map(\.state), [.processing, .processing, .ready, .duplicate, .failed])
        XCTAssertEqual(list.map(\.canRetry), [false, false, false, false, true])
        XCTAssertEqual(list[4].failure, "This file could not be read as a photo.")
        XCTAssertEqual(list[2].fileName, "ready.jpg")
        XCTAssertEqual(list[2].bytes, 2000)
    }

    func testAnUploadBeingSentIsShownOnceNotTwice() {
        let list = entries(
            [job("a", phase: .sending, uploadID: "u1")],
            ["u1": record("uploading"), "u2": record("uploading")]
        )
        XCTAssertEqual(list.map(\.key), ["a", "u2"])
        XCTAssertEqual(list.map(\.state), [.uploading, .elsewhere])
    }

    func testUploadsFromElsewhereAreTakenAsAbandonedAfterSixHours() {
        let list = entries([], [
            "u1": record("uploading", age: 6 * 3600 - 1, created: 10),
            "u2": record("uploading", age: 6 * 3600 + 1, created: 20),
        ])
        XCTAssertEqual(list.map(\.state), [.elsewhere, .interrupted])
        XCTAssertEqual(list[1].failure, "This upload did not finish. Add the file again.")
        // The file is not to hand, so there is nothing to try again with.
        XCTAssertEqual(list.map(\.canRetry), [false, false])
        XCTAssertFalse(UploadState.elsewhere.isRemovable)
        XCTAssertTrue(UploadState.interrupted.isRemovable)
    }

    func testOffersAnotherGoAtWhatHasStalled() {
        let list = entries([], [
            "u1": record("uploaded", age: 3 * 60 - 1, created: 10),
            "u2": record("uploaded", age: 3 * 60 + 1, created: 20),
            "u3": record("processing", age: 64 * 60, created: 30),
            "u4": record("processing", age: 66 * 60, created: 40),
        ])
        XCTAssertEqual(list.map(\.state), [.processing, .failed, .processing, .failed])
        XCTAssertEqual(list[1].failure, "This is taking longer than it should. Try again.")
        XCTAssertEqual(list[3].failure, "This is taking longer than it should. Try again.")
        XCTAssertEqual(list.map(\.canRetry), [false, true, false, true])
    }

    func testSumsUpTheListInTheWebAppsWords() {
        XCTAssertEqual(UploadRules.summary(entries([job("a")])).text, "Adding 1 file")
        XCTAssertEqual(UploadRules.summary(entries([job("a"), job("b", phase: .sending)], ["u": record("processing")])).text, "Adding 3 files")

        let mixed = UploadRules.summary(entries([job("a", phase: .sending), job("b", phase: .failed)], ["u": record("ready")]))
        XCTAssertEqual(mixed, UploadRules.Summary(text: "Adding 1 file", failed: "1 failed", finished: 1))

        let failed = UploadRules.summary(entries([job("b", phase: .failed)], ["u": record("ready"), "v": record("failed")]))
        XCTAssertEqual(failed, UploadRules.Summary(text: "2 could not be added", failed: nil, finished: 1))

        XCTAssertEqual(UploadRules.summary(entries([], ["u": record("ready")])).text, "1 file added")
        XCTAssertEqual(UploadRules.summary(entries([], ["u": record("ready"), "v": record("duplicate")])).text, "2 files added")
    }

    func testSaysHowAFileIsGettingOn() {
        let sending = entries([job("a", phase: .sending, bytes: 340_000_000)], progress: 0.129)[0]
        XCTAssertEqual(UploadRules.detail(sending, hold: nil), "Uploading · 12% of 340 MB")
        XCTAssertEqual(UploadRules.detail(sending, hold: .wifi), "Waiting for Wi-Fi · 12% of 340 MB")
        XCTAssertEqual(UploadRules.detail(sending, hold: .offline), "Waiting for a connection · 12% of 340 MB")

        // Only what is being sent waits on the connection.
        XCTAssertEqual(UploadRules.detail(entries([job("a")])[0], hold: .wifi), "Waiting")
        let states: [(String, String)] = [
            ("uploaded", "Getting it ready"),
            ("ready", "Added"),
            ("duplicate", "Already in the library"),
            ("failed", "Could not be added"),
        ]
        for (status, label) in states {
            XCTAssertEqual(UploadRules.detail(entries([], ["u": record(status)])[0], hold: .wifi), label)
        }
        XCTAssertEqual(UploadState.elsewhere.label, "Uploading from another tab or device")
        XCTAssertEqual(UploadState.interrupted.label, "Did not finish")
    }
}
