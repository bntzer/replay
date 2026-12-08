import FirebaseAuth
import Foundation

/// A token that unlocks one library's files on the media Worker for a few hours.
struct MediaSession: Codable, Equatable {
    let token: String
    /// Unix time, in seconds.
    let expiresAt: Double
    /// The library the token opens. It opens no other.
    let libraryID: String

    var remaining: TimeInterval { expiresAt - Date().timeIntervalSince1970 }

    /// Small picture for the grid. Photos and videos both have one.
    func thumbURL(itemID: String) -> URL { url("l/\(libraryID)/i/\(itemID)/thumb.jpg") }
    /// Screen-sized picture: the photo itself, or the still shown before a video plays.
    func screenURL(itemID: String) -> URL { url("l/\(libraryID)/i/\(itemID)/screen.jpg") }
    func masterURL(itemID: String) -> URL { url("l/\(libraryID)/i/\(itemID)/master.m3u8") }
    /// One face, cropped from its photo or video. A face's ID starts with its item's.
    func faceURL(faceID: String) -> URL {
        url("l/\(libraryID)/i/\(faceID.prefix(16))/face-\(faceID.dropFirst(17)).jpg")
    }
    /// The motion of a Live Photo.
    func liveURL(itemID: String) -> URL { url("l/\(libraryID)/i/\(itemID)/live.mp4") }
    /// The file as it was added. `key` is the one stored on the item, which only ever points into its own library.
    func originalURL(key: String) -> URL { url(key) }

    private func url(_ key: String) -> URL {
        AppConfig.mediaBaseURL.appending(path: "t/\(token)/\(key)")
    }
}

enum MediaAccessError: LocalizedError {
    /// The account is not a member, or no longer one.
    case forbidden
    case unreachable

    var errorDescription: String? {
        switch self {
        case .forbidden: "This account does not have access to this library."
        case .unreachable: "Could not reach the video server. Check your connection."
        }
    }
}

/// Exchanges the signed-in account for media tokens, reusing one while it has enough life left.
actor MediaAccess {
    static let shared = MediaAccess()

    /// Posters keep working as long as the token has this much life left.
    static let browseMinRemaining: TimeInterval = 60 * 60
    /// Playback starts with at least this much, so a long tape cannot expire midway.
    static let playbackMinRemaining: TimeInterval = 6 * 60 * 60

    private static let storageKey = "replay.mediaSessions"
    private struct Stored: Codable {
        let uid: String
        let session: MediaSession
    }
    /// What the Worker answers with.
    private struct Issued: Decodable {
        let token: String
        let expiresAt: Double
    }

    private var inFlight: (key: String, task: Task<MediaSession, Error>)?

    func session(for user: User, libraryID: String, minRemaining: TimeInterval) async throws -> MediaSession {
        let key = "\(user.uid):\(libraryID)"
        if let stored = stored(uid: user.uid, libraryID: libraryID), stored.remaining > minRemaining { return stored }
        if let inFlight, inFlight.key == key { return try await inFlight.task.value }

        let uid = user.uid
        let task = Task { try await Self.request(for: user, libraryID: libraryID) }
        inFlight = (key, task)
        defer { inFlight = nil }

        let session = try await task.value
        if let data = try? JSONEncoder().encode(Stored(uid: uid, session: session)) {
            UserDefaults.standard.set(data, forKey: Self.storageKey)
        }
        return session
    }

    func clear() {
        UserDefaults.standard.removeObject(forKey: Self.storageKey)
    }

    private func stored(uid: String, libraryID: String) -> MediaSession? {
        guard let data = UserDefaults.standard.data(forKey: Self.storageKey),
              let stored = try? JSONDecoder().decode(Stored.self, from: data),
              stored.uid == uid, stored.session.libraryID == libraryID
        else { return nil }
        return stored.session
    }

    private static func request(for user: User, libraryID: String) async throws -> MediaSession {
        var request = URLRequest(url: AppConfig.mediaBaseURL.appending(path: "session"))
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(["libraryId": libraryID])

        let data: Data
        let response: URLResponse
        do {
            request.setValue("Bearer \(try await user.getIDToken())", forHTTPHeaderField: "Authorization")
            (data, response) = try await URLSession.shared.data(for: request)
        } catch {
            throw MediaAccessError.unreachable
        }
        guard let status = (response as? HTTPURLResponse)?.statusCode else { throw MediaAccessError.unreachable }
        if status == 403 { throw MediaAccessError.forbidden }
        guard status == 200, let issued = try? JSONDecoder().decode(Issued.self, from: data) else {
            throw MediaAccessError.unreachable
        }
        return MediaSession(token: issued.token, expiresAt: issued.expiresAt, libraryID: libraryID)
    }
}
