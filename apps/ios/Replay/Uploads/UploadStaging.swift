import Foundation

/// Files waiting to be sent, kept in the app's own storage as the parts they will travel in.
/// The system sends each part from its file, which is what lets sending carry on with the app closed.
enum UploadStaging {
    enum Failure: LocalizedError {
        case unreadable
        case noRoom

        var errorDescription: String? {
            switch self {
            case .unreadable: "This file could not be read."
            case .noRoom: "There is not enough room on this device to get this ready to send."
            }
        }
    }

    /// Everything to do with uploads lives under here, out of backups.
    static let root: URL = {
        var url = URL.applicationSupportDirectory.appending(path: "Uploads", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        return url
    }()

    static var queueFile: URL { root.appending(path: "queue.json") }
    private static var staged: URL { root.appending(path: "staged", directoryHint: .isDirectory) }

    static func folder(jobID: String) -> URL {
        staged.appending(path: jobID, directoryHint: .isDirectory)
    }

    static func partURL(jobID: String, slot: UploadSlot, number: Int) -> URL {
        folder(jobID: jobID).appending(path: "\(slot.rawValue)-\(number).part")
    }

    /// Copies a file into staging as parts. Returns its size.
    static func split(_ source: URL, jobID: String, slot: UploadSlot, partBytes: Int64 = MediaTypes.partBytes) throws -> Int64 {
        let folder = folder(jobID: jobID)
        let handle: FileHandle
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            handle = try FileHandle(forReadingFrom: source)
        } catch {
            throw Failure.unreadable
        }
        defer { try? handle.close() }

        var total: Int64 = 0
        var number = 0
        while true {
            let chunk: Data
            do {
                chunk = try autoreleasepool { try read(handle, count: Int(partBytes)) }
            } catch {
                throw Failure.unreadable
            }
            if chunk.isEmpty { break }
            number += 1
            do {
                // Readable while the phone is locked, as long as it has been unlocked once since it was turned on.
                try chunk.write(
                    to: partURL(jobID: jobID, slot: slot, number: number),
                    options: .completeFileProtectionUntilFirstUserAuthentication
                )
            } catch {
                throw Failure.noRoom
            }
            total += Int64(chunk.count)
            if Int64(chunk.count) < partBytes { break }
        }
        return total
    }

    /// Reads until `count` bytes are in hand or the file ends.
    private static func read(_ handle: FileHandle, count: Int) throws -> Data {
        var data = Data()
        while data.count < count {
            guard let more = try handle.read(upToCount: count - data.count), !more.isEmpty else { break }
            data.append(more)
        }
        return data
    }

    static func remove(jobID: String) {
        try? FileManager.default.removeItem(at: folder(jobID: jobID))
    }

    /// Folders in staging that no upload in the queue owns, left by a crash part-way through picking.
    static func removeAll(except keep: Set<String>) {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: staged.path)) ?? []
        for name in names where !keep.contains(name) { remove(jobID: name) }
    }

    static func removeEverything() {
        try? FileManager.default.removeItem(at: staged)
        try? FileManager.default.removeItem(at: queueFile)
    }
}
