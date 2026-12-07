import FirebaseAuth
import FirebaseFirestore
import FirebaseFunctions
import Foundation
import Network
import Observation
import UIKit

enum UploadSettings {
    static let mobileDataKey = "replay.uploadsUseMobileData"

    /// Uploads wait for Wi-Fi unless this has been turned on.
    static var usesMobileData: Bool { UserDefaults.standard.bool(forKey: mobileDataKey) }
}

/// A file that has been picked and staged, ready to join the queue.
struct StagedPick {
    let jobID: String
    let main: StagedFile
    var live: StagedFile?
    var lastModifiedMs: Int64?
    /// Why it cannot be added, when it cannot.
    var refusal: String?
}

/// Sends photos and videos to the library and follows them until they appear in it.
/// The Swift counterpart of `apps/web/src/upload/UploadProvider.tsx`, with one difference:
/// the queue is saved and the sending is done by the system, so it carries on when the
/// phone is locked or the app is closed.
@MainActor
@Observable
final class UploadQueue {
    static let shared = UploadQueue()

    /// Uploads this phone is sending, or failed to send. Once one has arrived whole it
    /// leaves this list, and what the server says about it takes over.
    private(set) var jobs: [UploadJob] = []
    /// What the server knows of this person's uploads in the library on screen.
    private(set) var records: [String: UploadRecord] = [:]
    /// How much of each part in flight has left the phone.
    private(set) var sent: [PartRef: Int64] = [:]
    /// Files picked and still being copied into the queue.
    private(set) var preparing = 0
    private(set) var hold: UploadHold?

    /// Files announced to the servers at once.
    private static let concurrentStarts = 2
    /// New files are not started while this many parts are already queued with the system.
    private static let queuedPartsLimit = 48
    private static let partAttempts = 4
    private static let interrupted = "The upload was interrupted. Check your connection and try again."

    @ObservationIgnored private let transport = UploadTransport()
    @ObservationIgnored private var inFlight: Set<PartRef> = []
    @ObservationIgnored private var attempts: [PartRef: Int] = [:]
    /// Jobs with a step under way that awaits the servers.
    @ObservationIgnored private var busy: Set<String> = []
    /// Set once the media server has refused a part sent on its ticket alone, as one that has not
    /// been updated to take them does. Parts are sent with the sign-in from then on.
    @ObservationIgnored private var ticketAloneRefused = false
    /// Uploads this phone has given up on. The server's record of each lingers for a moment, and is not shown.
    @ObservationIgnored private var abandoned: Set<String> = []
    @ObservationIgnored private var listener: ListenerRegistration?
    @ObservationIgnored private var bound: (uid: String, libraryID: String)?
    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private var online = true
    @ObservationIgnored private var onMobileData = false
    @ObservationIgnored private var backgroundDone: (() -> Void)?
    @ObservationIgnored private var resuming = false
    @ObservationIgnored private var resumeAgain = false

    private init() {
        if let data = try? Data(contentsOf: UploadStaging.queueFile),
           let saved = try? JSONDecoder().decode([UploadJob].self, from: data) {
            jobs = saved
        }
        UploadStaging.removeAll(except: Set(jobs.map(\.id)))

        transport.onSent = { [weak self] ref, bytes in
            MainActor.assumeIsolated { self?.partSent(ref, bytes) }
        }
        transport.onOutcome = { [weak self] ref, outcome in
            MainActor.assumeIsolated { self?.partEnded(ref, outcome) }
        }
        transport.onCaughtUp = { [weak self] in
            MainActor.assumeIsolated { self?.caughtUp() }
        }
        transport.connect()

        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            let mobile = online && path.usesInterfaceType(.cellular) && !path.usesInterfaceType(.wifi) && !path.usesInterfaceType(.wiredEthernet)
            Task { @MainActor in self?.networkChanged(online: online, onMobileData: mobile) }
        }
        monitor.start(queue: .global(qos: .utility))
    }

    // MARK: What is shown

    /// The uploads list for one library.
    func entries(libraryID: String, now: Date = Date()) -> [UploadEntry] {
        UploadRules.entries(
            jobs: jobs.filter { $0.libraryID == libraryID },
            progress: { self.progress(of: $0) },
            records: bound?.libraryID == libraryID ? records.filter { !abandoned.contains($0.key) } : [:],
            now: now
        )
    }

    private func progress(of job: UploadJob) -> Double {
        guard job.totalBytes > 0 else { return 0 }
        var bytes = job.arrivedBytes
        for (ref, count) in sent where ref.jobID == job.id && job[ref.slot]?.uploadID == ref.uploadID && job[ref.slot]?.parts[ref.number] == nil {
            bytes += count
        }
        return min(1, Double(bytes) / Double(job.totalBytes))
    }

    // MARK: Following the server

    /// Follows what the server says about this person's uploads in the library on screen.
    func bind(uid: String, libraryID: String) {
        guard bound?.uid != uid || bound?.libraryID != libraryID else { return }
        unbind()
        bound = (uid, libraryID)
        listener = Firestore.firestore().collection("libraries").document(libraryID).collection("uploads")
            .whereField("uploadedBy", isEqualTo: uid)
            .addSnapshotListener { [weak self] snapshot, _ in
                Task { @MainActor in
                    guard let self, let snapshot, self.bound?.libraryID == libraryID, self.bound?.uid == uid else { return }
                    self.records = Dictionary(uniqueKeysWithValues: snapshot.documents.map { ($0.documentID, Self.record(from: $0.data())) })
                }
            }
        Task { await resume() }
    }

    func unbind() {
        listener?.remove()
        listener = nil
        bound = nil
        records = [:]
    }

    private static func record(from data: [String: Any]) -> UploadRecord {
        UploadRecord(
            fileName: data["fileName"] as? String ?? "File",
            bytes: (data["bytes"] as? NSNumber)?.int64Value ?? 0,
            status: data["status"] as? String ?? "failed",
            failure: data["failure"] as? String,
            createdAt: (data["createdAt"] as? Timestamp)?.dateValue(),
            updatedAt: (data["updatedAt"] as? Timestamp)?.dateValue()
        )
    }

    // MARK: Adding

    /// Counts files in while they are being copied, so the list can say that something is coming.
    func willAdd(_ count: Int) {
        preparing += count
    }

    /// Takes a file that has been staged, or records why it could not be.
    func add(_ pick: StagedPick, uid: String, libraryID: String) {
        preparing = max(0, preparing - 1)
        // Signed out, or someone else signed in, while it was being copied.
        guard Auth.auth().currentUser?.uid == uid else {
            UploadStaging.remove(jobID: pick.jobID)
            return
        }
        var job = UploadJob(
            id: pick.jobID,
            uid: uid,
            libraryID: libraryID,
            main: pick.main,
            live: pick.live,
            lastModifiedMs: pick.lastModifiedMs,
            phase: .waiting
        )
        if let refusal = pick.refusal ?? MediaTypes.refusal(fileName: pick.main.fileName, bytes: pick.main.bytes) {
            job.phase = .failed
            job.failure = refusal
            job.final = true
            UploadStaging.remove(jobID: job.id)
        }
        jobs.append(job)
        save()
        pump()
    }

    // MARK: The queue

    private func job(_ id: String) -> UploadJob? {
        jobs.first { $0.id == id }
    }

    private func update(_ id: String, _ change: (inout UploadJob) -> Void) {
        guard let index = jobs.firstIndex(where: { $0.id == id }) else { return }
        change(&jobs[index])
        save()
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(jobs) else { return }
        try? data.write(to: UploadStaging.queueFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// Announces waiting files to the servers, a couple at a time.
    private func pump() {
        guard let uid = Auth.auth().currentUser?.uid else { return }
        while jobs.filter({ $0.phase == .starting }).count < Self.concurrentStarts, inFlight.count < Self.queuedPartsLimit,
              let next = jobs.first(where: { $0.phase == .waiting && $0.uid == uid }) {
            update(next.id) {
                $0.phase = .starting
                $0.failure = nil
            }
            busy.insert(next.id)
            Task {
                await begin(next.id)
                busy.remove(next.id)
                pump()
            }
        }
    }

    /// Starts an upload on the media server for each of a job's files, records it for the
    /// processor and everyone's progress display, and hands the parts to the system.
    private func begin(_ id: String) async {
        guard let user = Auth.auth().currentUser, let job = job(id), job.uid == user.uid else { return }
        do {
            let idToken = try await user.getIDToken()
            for slot in job.slots {
                guard let file = self.job(id)?[slot], file.uploadID == nil else { continue }
                let started = try await UploadAPI.start(libraryID: job.libraryID, fileName: file.fileName, bytes: file.bytes, idToken: idToken)
                var opened = file
                opened.uploadID = started.uploadId
                opened.ticket = started.ticket
                // Cancelled meanwhile, so what was just opened is closed again.
                guard self.job(id)?.phase == .starting else {
                    await UploadAPI.abandon(libraryID: job.libraryID, file: opened, idToken: idToken)
                    return
                }
                // The files were staged in parts of the size this app knows.
                guard started.partBytes == MediaTypes.partBytes else {
                    await UploadAPI.abandon(libraryID: job.libraryID, file: opened, idToken: idToken)
                    throw UploadFailure(message: "The upload could not be started. Update Replay and try again.")
                }
                update(id) { $0[slot] = opened }
            }
            guard let opened = self.job(id), opened.phase == .starting else { return }
            try await Self.announce(opened)
            guard self.job(id)?.phase == .starting else {
                // Cancelled while it was being announced. Cancelling could not have known of the record.
                Self.discard(libraryID: opened.libraryID, uploadID: opened.main.uploadID)
                return
            }
            update(id) { $0.phase = .sending }
            await sendParts(of: id)
        } catch let failure as UploadFailure {
            fail(id, failure.message)
        } catch {
            fail(id, failureMessage(error, fallback: Self.interrupted))
        }
    }

    /// The record the processor works from. Only the still of a Live Photo gets one, naming its clip.
    private static func announce(_ job: UploadJob) async throws {
        guard let uploadID = job.main.uploadID else { throw UploadFailure(message: interrupted) }
        var record: [String: Any] = [
            "fileName": job.main.fileName,
            "bytes": job.main.bytes,
            "contentType": MediaTypes.contentType(of: job.main.fileName),
            "lastModifiedMs": job.lastModifiedMs.map { $0 as Any } ?? NSNull(),
            "uploadedBy": job.uid,
            "status": "uploading",
            "failure": NSNull(),
            "itemId": NSNull(),
            "createdAt": FieldValue.serverTimestamp(),
            "updatedAt": FieldValue.serverTimestamp(),
        ]
        if let live = job.live, let liveID = live.uploadID {
            record["live"] = ["uploadId": liveID, "fileName": live.fileName, "bytes": live.bytes] as [String: Any]
        }
        try await Firestore.firestore().collection("libraries").document(job.libraryID)
            .collection("uploads").document(uploadID).setData(record)
    }

    /// Hands the system every part of a job that has neither arrived nor is already with it.
    private func sendParts(of id: String) async {
        guard let job = job(id), job.phase == .sending else { return }
        var authorization: String?
        if ticketAloneRefused {
            guard let idToken = try? await Auth.auth().currentUser?.getIDToken() else { return }
            authorization = "Bearer \(idToken)"
        }
        guard let job = self.job(id), job.phase == .sending else { return }
        for slot in job.slots {
            guard let file = job[slot], let uploadID = file.uploadID, let ticket = file.ticket else { continue }
            for number in file.missingParts {
                let ref = PartRef(jobID: id, slot: slot, number: number, uploadID: uploadID)
                guard !inFlight.contains(ref) else { continue }
                send(ref, libraryID: job.libraryID, ticket: ticket, authorization: authorization)
            }
        }
        if job.allPartsArrived { finish(id) }
    }

    private func send(_ ref: PartRef, libraryID: String, ticket: String, authorization: String?) {
        inFlight.insert(ref)
        transport.send(
            ref,
            file: UploadStaging.partURL(jobID: ref.jobID, slot: ref.slot, number: ref.number),
            to: UploadAPI.partURL(libraryID: libraryID, uploadID: ref.uploadID, number: ref.number),
            ticket: ticket,
            authorization: authorization,
            allowsCellular: UploadSettings.usesMobileData
        )
    }

    /// True while a part is still wanted: its job is sending, to the same upload, and it has not arrived.
    private func isWanted(_ ref: PartRef) -> Bool {
        guard let job = job(ref.jobID), job.phase == .sending, let file = job[ref.slot] else { return false }
        return file.uploadID == ref.uploadID && file.parts[ref.number] == nil
    }

    private func partSent(_ ref: PartRef, _ bytes: Int64) {
        guard isWanted(ref) else { return }
        sent[ref] = bytes
    }

    private func partEnded(_ ref: PartRef, _ outcome: PartOutcome) {
        inFlight.remove(ref)
        sent[ref] = nil
        // Left over from an attempt that has since been cancelled or started again.
        guard isWanted(ref) else { return }

        switch outcome {
        case .arrived(let etag):
            attempts[ref] = nil
            update(ref.jobID) { $0[ref.slot]?.parts[ref.number] = etag }
            if job(ref.jobID)?.allPartsArrived == true { finish(ref.jobID) }
            pump()
        case .cancelled:
            // Whoever cancelled it has seen to what happens next.
            break
        case .refused(status: 401, let code):
            // The ticket alone was not enough: it has run out, or the server wants the sign-in with every part.
            if code == "missing_id_token" { ticketAloneRefused = true }
            again(ref, signedIn: true, after: 0)
        case .refused(let status, _) where status < 500 && status != 429:
            // Being told no is not worth another go.
            fail(ref.jobID, Self.interrupted)
        case .refused, .dropped:
            let attempt = (attempts[ref] ?? 0) + 1
            attempts[ref] = attempt
            if attempt >= Self.partAttempts {
                fail(ref.jobID, Self.interrupted)
            } else {
                again(ref, signedIn: ticketAloneRefused, after: pow(2, Double(attempt)))
            }
        }
    }

    /// Sends a part once more. One that needs the sign-in and cannot get it is left for the next
    /// time the app is opened, when `resume` picks up whatever is missing.
    private func again(_ ref: PartRef, signedIn: Bool, after delay: TimeInterval) {
        busy.insert(ref.text)
        Task {
            defer { busy.remove(ref.text) }
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            var authorization: String?
            if signedIn {
                guard let idToken = try? await Auth.auth().currentUser?.getIDToken() else { return }
                authorization = "Bearer \(idToken)"
            }
            guard isWanted(ref), !inFlight.contains(ref),
                  let job = job(ref.jobID), let ticket = job[ref.slot]?.ticket
            else { return }
            send(ref, libraryID: job.libraryID, ticket: ticket, authorization: authorization)
        }
    }

    /// Every part has arrived: has the media server put each file together, then asks for the
    /// upload to be prepared. Trouble reaching the servers leaves the job as it is, to be
    /// finished the next time there is a chance. Only being told no fails it.
    private func finish(_ id: String) {
        guard !busy.contains(id), let job = job(id), job.phase == .sending || job.phase == .finishing, job.allPartsArrived else { return }
        update(id) { $0.phase = .finishing }
        busy.insert(id)
        let awake = Self.stayAwake("Finishing an upload")
        Task {
            defer {
                busy.remove(id)
                awake()
            }
            guard let user = Auth.auth().currentUser, user.uid == job.uid else { return }
            do {
                let idToken = try await user.getIDToken()
                // The clip first, so that the still is never whole without it.
                for slot in [UploadSlot.live, .main] {
                    guard let file = self.job(id)?[slot], !file.assembled else { continue }
                    // No longer open usually means already put together, with the answer lost on
                    // the way. The step after this finds out, by checking what was stored.
                    _ = try await Self.retrying { try await UploadAPI.assemble(libraryID: job.libraryID, file: file, idToken: idToken) }
                    update(id) { $0[slot]?.assembled = true }
                }
                guard let uploadID = self.job(id)?.main.uploadID, self.job(id)?.phase == .finishing else { return }

                // The files are safely there. Asking for them to be prepared is cheap to repeat.
                for attempt in 1...3 {
                    let result = try await Self.retrying {
                        try await Self.callable("completeUpload").call(["libraryId": job.libraryID, "uploadId": uploadID])
                    }
                    // `started: false` means the preparing could not be set going. Past the last attempt the
                    // file waits on the server, and is offered for another try once it has waited too long.
                    if (result.data as? [String: Any])?["started"] as? Bool != false || attempt >= 3 { break }
                    try? await Task.sleep(for: .seconds(1.5 * Double(attempt)))
                }

                // From here the server's record says how it is getting on.
                guard self.job(id)?.phase == .finishing else { return }
                jobs.removeAll { $0.id == id }
                save()
                UploadStaging.remove(jobID: id)
                pump()
            } catch let failure as UploadFailure {
                fail(id, failure.message)
            } catch let error where Self.isRefusal(error) {
                // The server looked and the file is not all there.
                fail(id, (error as NSError).code == FunctionsErrorCode.failedPrecondition.rawValue
                    ? "The file did not arrive whole. Try it again."
                    : failureMessage(error, fallback: Self.interrupted))
            } catch {
                // The servers could not be reached. Everything sent is kept, and `resume` comes back to this.
            }
        }
    }

    /// Asks the system for a little longer when the app is not in front, so that a few short
    /// requests can be seen through. Call what comes back when they are done.
    private static func stayAwake(_ name: String) -> () -> Void {
        let hold = BackgroundHold()
        // Out of time: what is under way is picked up by `resume` when the app next runs.
        hold.task = UIApplication.shared.beginBackgroundTask(withName: name) { hold.end() }
        return { hold.end() }
    }

    /// Runs something that talks to a server, again after a pause when the connection lets it down.
    private static func retrying<T>(_ work: () async throws -> T) async throws -> T {
        for attempt in 1...2 {
            do {
                return try await work()
            } catch {
                if error is UploadFailure || isRefusal(error) { throw error }
                try? await Task.sleep(for: .seconds(Double(attempt)))
            }
        }
        return try await work()
    }

    /// True when a function answered and said no, as opposed to not being reached.
    private static func isRefusal(_ error: Error) -> Bool {
        let error = error as NSError
        guard error.domain == FunctionsErrorDomain, let code = FunctionsErrorCode(rawValue: error.code) else { return false }
        return ![.internal, .unavailable, .deadlineExceeded, .unknown, .cancelled].contains(code)
    }

    private static func callable(_ name: String) -> HTTPSCallable {
        let callable = AppConfig.functions.httpsCallable(name)
        callable.timeoutInterval = 30
        return callable
    }

    /// Stops a job and says why. What had arrived is of no use without the rest, so the servers are told to drop it.
    private func fail(_ id: String, _ message: String, final: Bool = false) {
        guard let job = job(id) else { return }
        abandon(job)
        update(id) {
            $0.phase = .failed
            $0.failure = message
            $0.final = final
            $0.main.reset()
            $0.live?.reset()
        }
        Task { await transport.cancel { $0.jobID == id } }
        pump()
    }

    /// Tells both servers to throw away what they have of a job's uploads.
    private func abandon(_ job: UploadJob) {
        guard job.main.uploadID != nil || job.live?.uploadID != nil else { return }
        if let uploadID = job.main.uploadID { abandoned.insert(uploadID) }
        Task { await Self.abandonNow(job) }
    }

    private static func abandonNow(_ job: UploadJob) async {
        if let idToken = try? await Auth.auth().currentUser?.getIDToken() {
            for slot in job.slots {
                if let file = job[slot] { await UploadAPI.abandon(libraryID: job.libraryID, file: file, idToken: idToken) }
            }
        }
        if let uploadID = job.main.uploadID {
            _ = try? await callable("discardUpload").call(["libraryId": job.libraryID, "uploadId": uploadID])
        }
    }

    private static func discard(libraryID: String, uploadID: String?) {
        guard let uploadID else { return }
        Task { _ = try? await callable("discardUpload").call(["libraryId": libraryID, "uploadId": uploadID]) }
    }

    // MARK: Picking up again

    /// Brings the queue and the system's transfers back into step: after the app starts,
    /// when it comes to the front, and when the connection returns.
    func resume() async {
        // One at a time: two taking stock at once would each hand the system the same parts.
        guard !resuming else {
            resumeAgain = true
            return
        }
        resuming = true
        defer { resuming = false }
        repeat {
            resumeAgain = false
            await takeStock()
        } while resumeAgain
    }

    private func takeStock() async {
        guard let uid = Auth.auth().currentUser?.uid else { return }
        // Nothing of anyone else's is sent from this account.
        for job in jobs where job.uid != uid {
            jobs.removeAll { $0.id == job.id }
            UploadStaging.remove(jobID: job.id)
        }

        let running = await transport.running()
        inFlight = running.filter(isWanted)
        if running.count > inFlight.count {
            let wanted = inFlight
            await transport.cancel { !wanted.contains($0) }
        }

        for job in jobs {
            switch job.phase {
            case .starting where !busy.contains(job.id):
                // The app closed while it was being announced. It starts over.
                abandon(job)
                update(job.id) {
                    $0.phase = .waiting
                    $0.main.reset()
                    $0.live?.reset()
                }
            case .sending:
                await sendParts(of: job.id)
            case .finishing:
                finish(job.id)
            default:
                break
            }
        }
        save()
        pump()
    }

    private func networkChanged(online: Bool, onMobileData: Bool) {
        let returned = online && !self.online
        self.online = online
        self.onMobileData = onMobileData
        updateHold()
        if returned { Task { await resume() } }
    }

    private func updateHold() {
        let hold: UploadHold? = !online ? .offline : onMobileData && !UploadSettings.usesMobileData ? .wifi : nil
        if hold != self.hold { self.hold = hold }
    }

    /// The mobile data switch was flipped. Parts already with the system keep the setting they
    /// were handed over with, so they are taken back and handed over again.
    func mobileDataChanged() {
        updateHold()
        Task {
            await transport.cancel()
            inFlight = []
            sent = [:]
            await resume()
        }
    }

    // MARK: Waking in the background

    /// The system has started the app, or woken it, with news of parts sent while it was away.
    func backgroundEvents(completion: @escaping () -> Void) {
        backgroundDone = completion
        transport.connect()
    }

    /// All the news is in. The system is told so once what follows from it has been done.
    private func caughtUp() {
        let awake = Self.stayAwake("Catching up on uploads")
        Task {
            defer { awake() }
            await resume()
            // Finishing an upload takes a few requests. The system allows around half a minute.
            let deadline = Date().addingTimeInterval(20)
            while !busy.isEmpty, Date() < deadline {
                try? await Task.sleep(for: .milliseconds(200))
            }
            backgroundDone?()
            backgroundDone = nil
        }
    }

    // MARK: What the person can do

    /// Tries again. A file that never fully arrived is sent again from the start. One that
    /// arrived but could not be prepared is still on the server, so only the preparing is repeated.
    func retry(_ key: String, libraryID: String) {
        if let job = job(key) {
            guard job.phase == .failed, !job.final else { return }
            update(key) {
                $0.phase = .waiting
                $0.failure = nil
            }
            pump()
            return
        }
        Task { _ = try? await Self.callable("completeUpload").call(["libraryId": libraryID, "uploadId": key]) }
    }

    /// Cancels an upload on its way, or clears one that has ended from the list.
    func dismiss(_ key: String, libraryID: String) {
        guard let job = job(key) else {
            Self.discard(libraryID: libraryID, uploadID: key)
            return
        }
        jobs.removeAll { $0.id == key }
        save()
        abandon(job)
        Task {
            await transport.cancel { $0.jobID == key }
            UploadStaging.remove(jobID: key)
        }
        pump()
    }

    /// Clears everything that has finished.
    func clearFinished(libraryID: String) {
        for entry in entries(libraryID: libraryID) where entry.state == .ready || entry.state == .duplicate {
            dismiss(entry.key, libraryID: libraryID)
        }
    }

    // MARK: Signing out

    /// Cancels what is in flight, tells the servers to discard it, and deletes the staged
    /// files. Called while the account is still signed in, so that the servers will listen.
    func signOut() async {
        let leaving = jobs
        unbind()
        jobs = []
        await transport.cancel()
        inFlight = []
        sent = [:]
        attempts = [:]
        preparing = 0
        UploadStaging.removeEverything()

        // Telling the servers is worth a few seconds, and not worth being unable to sign out with no connection.
        let unfinished = leaving.filter { $0.main.uploadID != nil || $0.live?.uploadID != nil }
        guard !unfinished.isEmpty else { return }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let first = First { continuation.resume() }
            Task { @MainActor in
                await withTaskGroup(of: Void.self) { group in
                    for job in unfinished { group.addTask { await Self.abandonNow(job) } }
                }
                first.fire()
            }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(6))
                first.fire()
            }
        }
    }

    /// Runs something the first time it is asked to, and never again.
    @MainActor
    private final class First {
        private var action: (() -> Void)?
        init(_ action: @escaping () -> Void) { self.action = action }
        func fire() {
            action?()
            action = nil
        }
    }

    /// Nobody is signed in: nothing is left on the phone from whoever was.
    func signedOut() {
        guard !jobs.isEmpty || bound != nil else { return }
        unbind()
        jobs = []
        inFlight = []
        sent = [:]
        attempts = [:]
        Task {
            await transport.cancel()
            UploadStaging.removeEverything()
        }
    }
}

/// A request to be left running for a short while after the app leaves the screen.
@MainActor
private final class BackgroundHold {
    var task = UIBackgroundTaskIdentifier.invalid

    func end() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}
