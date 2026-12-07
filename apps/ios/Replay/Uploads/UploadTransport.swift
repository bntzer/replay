import Foundation

/// How sending a part ended.
enum PartOutcome: Equatable {
    /// With the server's receipt for it.
    case arrived(etag: String)
    /// The server said no. `code` is the `error` it gave.
    case refused(status: Int, code: String?)
    /// The connection failed, or the answer made no sense.
    case dropped
    case cancelled
}

/// Sends parts through the system's background transfer service, which carries on while the
/// app is suspended or closed, and starts the app again when there is news.
///
/// The session calls back on the main queue, so everything here runs on the main thread.
final class UploadTransport: NSObject, URLSessionDataDelegate {
    static let identifier = "\(Bundle.main.bundleIdentifier ?? "com.replay.app").uploads"
    /// The media server repeats a part's receipt here, as well as in the body.
    static let etagHeader = "X-Part-ETag"

    /// How many bytes of a part have left the phone.
    var onSent: ((PartRef, Int64) -> Void)?
    var onOutcome: ((PartRef, PartOutcome) -> Void)?
    /// The system has finished telling of what happened while the app was away.
    var onCaughtUp: (() -> Void)?

    private var bodies: [Int: Data] = [:]

    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        configuration.sessionSendsLaunchEvents = true
        // Someone is waiting for these, so they are not left for a convenient moment.
        configuration.isDiscretionary = false
        configuration.httpMaximumConnectionsPerHost = 3
        return URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
    }()

    /// Connects to the transfers the system already holds for the app, so that news of them arrives.
    func connect() {
        _ = session
    }

    func send(_ ref: PartRef, file: URL, to url: URL, ticket: String, authorization: String?, allowsCellular: Bool) {
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue(ticket, forHTTPHeaderField: "X-Upload-Ticket")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        if let authorization { request.setValue(authorization, forHTTPHeaderField: "Authorization") }
        request.allowsCellularAccess = allowsCellular
        let task = session.uploadTask(with: request, fromFile: file)
        task.taskDescription = ref.text
        task.resume()
    }

    /// The parts the system is holding, sent or still to send.
    func running() async -> Set<PartRef> {
        Set(await session.allTasks.filter { $0.state == .running || $0.state == .suspended }.compactMap { PartRef(text: $0.taskDescription) })
    }

    /// Stops the transfers picked out. Each still reports `.cancelled`.
    func cancel(where matches: @escaping (PartRef) -> Bool = { _ in true }) async {
        for task in await session.allTasks {
            // A transfer with no label is none of ours to keep.
            guard let ref = PartRef(text: task.taskDescription) else {
                task.cancel()
                continue
            }
            if matches(ref) { task.cancel() }
        }
    }

    // MARK: URLSessionDataDelegate

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard let ref = PartRef(text: task.taskDescription) else { return }
        onSent?(ref, totalBytesSent)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        // Answers are a line of JSON. Anything long is not one of them.
        guard (bodies[dataTask.taskIdentifier]?.count ?? 0) + data.count <= 4096 else { return }
        bodies[dataTask.taskIdentifier, default: Data()].append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let body = bodies.removeValue(forKey: task.taskIdentifier)
        guard let ref = PartRef(text: task.taskDescription) else { return }
        onOutcome?(ref, Self.outcome(response: task.response, body: body, error: error))
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        onCaughtUp?()
    }

    static func outcome(response: URLResponse?, body: Data?, error: Error?) -> PartOutcome {
        if let error {
            let error = error as NSError
            return error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled ? .cancelled : .dropped
        }
        guard let response = response as? HTTPURLResponse else { return .dropped }
        let answer = body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        if response.statusCode == 200 {
            let etag = response.value(forHTTPHeaderField: etagHeader) ?? answer?["etag"] as? String
            guard let etag, !etag.isEmpty else { return .dropped }
            return .arrived(etag: etag)
        }
        return .refused(status: response.statusCode, code: answer?["error"] as? String)
    }
}

/// What went wrong with an upload, in words for the person who added it.
struct UploadFailure: Error {
    let message: String
}

/// The media server's side of an upload: starting it, putting it together and abandoning it.
/// These need the sign-in, and are made while the app is running. The parts in between go
/// through `UploadTransport`.
enum UploadAPI {
    struct Started: Decodable {
        let uploadId: String
        let ticket: String
        let partBytes: Int64
    }

    enum Assembly {
        case assembled
        /// The upload is no longer open: already put together, or thrown away.
        case gone
    }

    private static func base(_ libraryID: String) -> URL {
        AppConfig.mediaBaseURL.appending(path: "l/\(libraryID)/uploads")
    }

    static func partURL(libraryID: String, uploadID: String, number: Int) -> URL {
        base(libraryID).appending(path: "\(uploadID)/parts/\(number)")
    }

    private static func request(_ url: URL, method: String, idToken: String, ticket: String? = nil, json: Any? = nil) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 30
        request.setValue("Bearer \(idToken)", forHTTPHeaderField: "Authorization")
        if let ticket { request.setValue(ticket, forHTTPHeaderField: "X-Upload-Ticket") }
        if let json {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: json)
        }
        return request
    }

    private static func status(_ response: URLResponse) -> Int {
        (response as? HTTPURLResponse)?.statusCode ?? 0
    }

    /// Throws `UploadFailure` when the server refuses, and whatever the connection threw otherwise.
    static func start(libraryID: String, fileName: String, bytes: Int64, idToken: String) async throws -> Started {
        let request = request(base(libraryID), method: "POST", idToken: idToken, json: ["fileName": fileName, "bytes": bytes])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard status(response) == 201, let started = try? JSONDecoder().decode(Started.self, from: data) else {
            let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            throw UploadFailure(message: answer?["message"] as? String ?? "The upload could not be started.")
        }
        return started
    }

    static func assemble(libraryID: String, file: StagedFile, idToken: String) async throws -> Assembly {
        guard let uploadID = file.uploadID, let ticket = file.ticket else { return .gone }
        let parts = (1...file.partCount).map { ["partNumber": $0, "etag": file.parts[$0] ?? ""] as [String: Any] }
        let request = request(
            base(libraryID).appending(path: "\(uploadID)/complete"),
            method: "POST",
            idToken: idToken,
            ticket: ticket,
            json: ["parts": parts]
        )
        let (_, response) = try await URLSession.shared.data(for: request)
        switch status(response) {
        case 200: return .assembled
        case 409: return .gone
        case 500...: throw URLError(.badServerResponse)
        case 429: throw URLError(.badServerResponse)
        default: throw UploadFailure(message: "The file did not arrive whole. Try it again.")
        }
    }

    /// Throws away what the media server has of an upload. Failing to is not worth reporting.
    static func abandon(libraryID: String, file: StagedFile, idToken: String) async {
        guard let uploadID = file.uploadID, let ticket = file.ticket else { return }
        var request = request(base(libraryID).appending(path: uploadID), method: "DELETE", idToken: idToken, ticket: ticket)
        request.timeoutInterval = 10
        _ = try? await URLSession.shared.data(for: request)
    }
}
