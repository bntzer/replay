import Foundation

/// Which file of an upload: the photo or video itself, or the moving part of a Live Photo.
enum UploadSlot: String, Codable, CaseIterable {
    case main
    case live
}

/// Sizes of the parts a file travels in.
enum UploadMath {
    static func partCount(bytes: Int64, partBytes: Int64 = MediaTypes.partBytes) -> Int {
        max(1, Int((bytes + partBytes - 1) / partBytes))
    }

    /// Every part is full size but the last, which is whatever is left.
    static func partLength(_ number: Int, of bytes: Int64, partBytes: Int64 = MediaTypes.partBytes) -> Int64 {
        let count = partCount(bytes: bytes, partBytes: partBytes)
        guard number >= 1, number <= count else { return 0 }
        return number < count ? partBytes : bytes - partBytes * Int64(count - 1)
    }
}

/// One file as it is staged on this phone, and how far it has got.
struct StagedFile: Codable, Equatable {
    let fileName: String
    let bytes: Int64
    /// From the media server, once the upload has been started.
    var uploadID: String?
    /// Proof to the media server of having started this upload.
    var ticket: String?
    /// Receipts for the parts that have arrived, by part number.
    var parts: [Int: String] = [:]
    /// True once the server has put the parts together.
    var assembled = false

    var partCount: Int { UploadMath.partCount(bytes: bytes) }

    var missingParts: [Int] {
        (1...partCount).filter { parts[$0] == nil }
    }

    var arrivedBytes: Int64 {
        parts.keys.reduce(0) { $0 + UploadMath.partLength($1, of: bytes) }
    }

    /// Back to nothing sent, for sending again from the start.
    mutating func reset() {
        uploadID = nil
        ticket = nil
        parts = [:]
        assembled = false
    }
}

/// A photo or video on its way from this phone to the library. Saved to disk, so that it
/// survives the app being closed while the system carries on sending.
struct UploadJob: Codable, Equatable, Identifiable {
    enum Phase: String, Codable {
        case waiting
        /// Being announced to the servers.
        case starting
        /// Its parts are with the system, being sent.
        case sending
        /// Everything has arrived, and the servers are being told so.
        case finishing
        case failed
    }

    let id: String
    /// Whose it is. Nothing is sent for anyone but the account that added it.
    let uid: String
    let libraryID: String
    var main: StagedFile
    /// The moving part of a Live Photo.
    var live: StagedFile?
    /// The file's own modified time, used as its date when nothing better is inside it.
    let lastModifiedMs: Int64?
    var phase: Phase
    /// Why it failed, in words for the person who added it.
    var failure: String?
    /// True when trying again could not help.
    var final = false

    var slots: [UploadSlot] { live == nil ? [.main] : [.main, .live] }
    var totalBytes: Int64 { main.bytes + (live?.bytes ?? 0) }
    var arrivedBytes: Int64 { main.arrivedBytes + (live?.arrivedBytes ?? 0) }

    var allPartsArrived: Bool {
        main.missingParts.isEmpty && (live?.missingParts.isEmpty ?? true)
    }

    subscript(slot: UploadSlot) -> StagedFile? {
        get { slot == .main ? main : live }
        set {
            switch slot {
            case .main: if let newValue { main = newValue }
            case .live: live = newValue
            }
        }
    }
}

/// One part of one file of one upload, as a background transfer is labelled.
struct PartRef: Hashable {
    let jobID: String
    let slot: UploadSlot
    let number: Int
    /// The upload the part belongs to, which tells a transfer left over from an earlier attempt from a current one.
    let uploadID: String

    var text: String { "\(jobID)|\(slot.rawValue)|\(number)|\(uploadID)" }

    init(jobID: String, slot: UploadSlot, number: Int, uploadID: String) {
        self.jobID = jobID
        self.slot = slot
        self.number = number
        self.uploadID = uploadID
    }

    init?(text: String?) {
        let fields = (text ?? "").split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        guard fields.count == 4, !fields[0].isEmpty, !fields[3].isEmpty,
              let slot = UploadSlot(rawValue: fields[1]),
              let number = Int(fields[2]), number >= 1
        else { return nil }
        self.init(jobID: fields[0], slot: slot, number: number, uploadID: fields[3])
    }
}

/// What the server knows of an upload: `libraries/{libraryId}/uploads/{uploadId}`.
struct UploadRecord: Equatable {
    var fileName: String
    var bytes: Int64
    /// `uploading`, `uploaded`, `processing`, `ready`, `duplicate` or `failed`.
    var status: String
    var failure: String?
    var createdAt: Date?
    var updatedAt: Date?
}

enum UploadState: Equatable {
    case waiting
    case uploading
    /// Being sent from another device, so there is nothing to show but that.
    case elsewhere
    case processing
    case ready
    case duplicate
    case failed
    case interrupted

    /// The web app's words, in `apps/web/src/upload/UploadPanel.tsx`.
    var label: String {
        switch self {
        case .waiting: "Waiting"
        case .uploading: "Uploading"
        case .elsewhere: "Uploading from another tab or device"
        case .processing: "Getting it ready"
        case .ready: "Added"
        case .duplicate: "Already in the library"
        case .failed: "Could not be added"
        case .interrupted: "Did not finish"
        }
    }

    var isProblem: Bool { self == .failed || self == .interrupted }
    var isBusy: Bool { [.waiting, .uploading, .elsewhere, .processing].contains(self) }
    /// What is being sent from elsewhere, or prepared right now, is not this phone's to cancel.
    var isRemovable: Bool { self != .processing && self != .elsewhere }
}

/// A row of the uploads list.
struct UploadEntry: Identifiable, Equatable {
    /// A local ID until the upload has left this phone, then the server's.
    let key: String
    let fileName: String
    let bytes: Int64
    let state: UploadState
    /// Zero to one, while uploading.
    let progress: Double
    let failure: String?
    let canRetry: Bool

    var id: String { key }
}

/// Why uploads are standing still, when they are.
enum UploadHold: Equatable {
    /// On mobile data, with uploads kept to Wi-Fi.
    case wifi
    case offline

    var label: String {
        switch self {
        case .wifi: "Waiting for Wi-Fi"
        case .offline: "Waiting for a connection"
        }
    }
}

/// How the uploads list is put together and summed up. Follows `apps/web/src/upload/UploadProvider.tsx`.
enum UploadRules {
    /// Preparing normally starts within seconds of a file arriving.
    static let stalledWaiting: TimeInterval = 3 * 60
    /// Nothing takes longer than an hour to prepare, because nothing is allowed to.
    static let stalledProcessing: TimeInterval = 65 * 60
    /// A big video on a slow connection can take hours. After this it is taken to have been abandoned.
    static let elsewhereLimit: TimeInterval = 6 * 60 * 60
    static let stalledMessage = "This is taking longer than it should. Try again."
    static let interruptedMessage = "This upload did not finish. Add the file again."

    /// This phone's uploads first, in the order they were added, then what the server knows
    /// of the person's others: ones this phone has finished sending, and ones from elsewhere.
    static func entries(
        jobs: [UploadJob],
        progress: (UploadJob) -> Double,
        records: [String: UploadRecord],
        now: Date
    ) -> [UploadEntry] {
        var entries: [UploadEntry] = []
        var claimed: Set<String> = []

        for job in jobs {
            if let id = job.main.uploadID { claimed.insert(id) }
            let state: UploadState = switch job.phase {
            case .waiting: .waiting
            case .starting, .sending, .finishing: .uploading
            case .failed: .failed
            }
            entries.append(UploadEntry(
                key: job.id,
                fileName: job.main.fileName,
                bytes: job.totalBytes,
                state: state,
                progress: state == .uploading ? progress(job) : 0,
                failure: job.failure,
                canRetry: !job.final
            ))
        }

        let others = records.filter { !claimed.contains($0.key) }
            .sorted { ($0.value.createdAt ?? .distantFuture, $0.key) > ($1.value.createdAt ?? .distantFuture, $1.key) }
        for (uploadID, record) in others {
            let age = now.timeIntervalSince(record.updatedAt ?? now)
            var state: UploadState = switch record.status {
            case "uploading": age < elsewhereLimit ? .elsewhere : .interrupted
            case "uploaded", "processing": .processing
            case "ready": .ready
            case "duplicate": .duplicate
            default: .failed
            }
            var failure = state == .interrupted ? interruptedMessage : record.failure
            // One that should have moved on by now can be nudged.
            if (record.status == "uploaded" && age > stalledWaiting) || (record.status == "processing" && age > stalledProcessing) {
                state = .failed
                failure = stalledMessage
            }
            entries.append(UploadEntry(
                key: uploadID,
                fileName: record.fileName,
                bytes: record.bytes,
                state: state,
                progress: 0,
                failure: failure,
                // The file itself is no longer to hand, but one that got as far as the server can be prepared again.
                canRetry: state == .failed
            ))
        }
        return entries
    }

    struct Summary: Equatable {
        let text: String
        /// Shown beside the text while other files are still on their way.
        let failed: String?
        let finished: Int
    }

    static func summary(_ entries: [UploadEntry]) -> Summary {
        let busy = entries.filter(\.state.isBusy).count
        let problems = entries.filter(\.state.isProblem).count
        let finished = entries.count - busy - problems
        let text = if busy > 0 {
            "Adding \(busy) \(busy == 1 ? "file" : "files")"
        } else if problems > 0 {
            "\(problems) could not be added"
        } else {
            "\(finished) \(finished == 1 ? "file" : "files") added"
        }
        return Summary(text: text, failed: busy > 0 && problems > 0 ? "\(problems) failed" : nil, finished: finished)
    }

    /// The line under a file's name.
    static func detail(_ entry: UploadEntry, hold: UploadHold?) -> String {
        guard entry.state == .uploading else { return entry.state.label }
        let percent = Int((entry.progress * 100).rounded(.down))
        return "\(hold?.label ?? entry.state.label) · \(percent)% of \(Dates.formatBytes(entry.bytes))"
    }
}
