import UIKit

/// Thumbnails, kept on disk and in memory.
///
/// A picture's address changes every few hours, because the media token is part of it,
/// so copies are filed by library and item instead. Emptied on sign-out.
final class ImageStore: @unchecked Sendable {
    static let shared = ImageStore()

    /// The most disk the thumbnails may take. Past this, the ones looked at longest ago go.
    static let diskLimitBytes = 400 * 1024 * 1024

    private let memory = NSCache<NSString, UIImage>()
    private let screens = NSCache<NSString, UIImage>()
    private let folder: URL
    private let session: URLSession
    private let lock = NSLock()
    private var inFlight: [String: Task<UIImage?, Never>] = [:]

    init(folder: URL? = nil) {
        self.folder = folder
            ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "thumbs")
        memory.countLimit = 900
        screens.countLimit = 8
        let configuration = URLSessionConfiguration.default
        // Kept here instead, under a name that does not change with the token.
        configuration.urlCache = nil
        configuration.httpMaximumConnectionsPerHost = 8
        configuration.timeoutIntervalForRequest = 30
        session = URLSession(configuration: configuration)
    }

    private func key(_ libraryID: String, _ itemID: String) -> String { "\(libraryID)/\(itemID)" }

    private func file(_ libraryID: String, _ itemID: String) -> URL {
        folder.appending(path: libraryID).appending(path: "\(itemID).jpg")
    }

    /// The thumbnail if it is already in memory. Safe to call while drawing.
    func cached(libraryID: String, itemID: String) -> UIImage? {
        memory.object(forKey: key(libraryID, itemID) as NSString)
    }

    /// The thumbnail from memory, from disk, or from `url`, in that order. Nil when it cannot be had.
    func thumbnail(libraryID: String, itemID: String, url: URL?) async -> UIImage? {
        let key = key(libraryID, itemID)
        if let image = memory.object(forKey: key as NSString) { return image }

        let task: Task<UIImage?, Never> = lock.withLock {
            if let running = inFlight[key] { return running }
            let file = file(libraryID, itemID)
            let task = Task<UIImage?, Never>.detached(priority: .userInitiated) { [session, memory] in
                var data = try? Data(contentsOf: file)
                if data == nil, let url {
                    guard let (fetched, response) = try? await session.data(from: url),
                          (response as? HTTPURLResponse)?.statusCode == 200
                    else { return nil }
                    data = fetched
                    try? FileManager.default.createDirectory(
                        at: file.deletingLastPathComponent(),
                        withIntermediateDirectories: true
                    )
                    try? fetched.write(to: file, options: .atomic)
                }
                // Decoded here rather than on first draw, which would stall scrolling.
                guard let data, let image = UIImage(data: data)?.preparingForDisplay() else { return nil }
                memory.setObject(image, forKey: key as NSString)
                return image
            }
            inFlight[key] = task
            return task
        }
        let image = await task.value
        lock.withLock { inFlight[key] = nil }
        return image
    }

    /// The screen-sized picture if it is already in memory.
    func cachedScreen(libraryID: String, itemID: String) -> UIImage? {
        screens.object(forKey: key(libraryID, itemID) as NSString)
    }

    /// The screen-sized picture: a photo itself, or the still shown before a video plays.
    /// Only the last few looked at are kept, and only in memory.
    func screen(libraryID: String, itemID: String, url: URL) async -> UIImage? {
        let key = key(libraryID, itemID) as NSString
        if let image = screens.object(forKey: key) { return image }
        guard let (data, response) = try? await session.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let image = await UIImage(data: data)?.byPreparingForDisplay()
        else { return nil }
        screens.setObject(image, forKey: key)
        return image
    }

    /// Forgets everything, so nothing is left for the next person to use this phone.
    func clear() {
        screens.removeAllObjects()
        lock.withLock {
            inFlight.values.forEach { $0.cancel() }
            inFlight = [:]
        }
        memory.removeAllObjects()
        try? FileManager.default.removeItem(at: folder)
    }

    /// Deletes the thumbnails not looked at for longest until what is left fits the limit.
    func trim(to limit: Int = ImageStore.diskLimitBytes) {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey, .contentAccessDateKey]
        guard let walker = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: Array(keys)) else { return }
        var files: [(url: URL, size: Int, used: Date)] = []
        var total = 0
        for case let url as URL in walker {
            guard let values = try? url.resourceValues(forKeys: keys), values.isRegularFile == true else { continue }
            let size = values.fileSize ?? 0
            total += size
            files.append((url, size, values.contentAccessDate ?? .distantPast))
        }
        guard total > limit else { return }
        for file in files.sorted(by: { $0.used < $1.used }) {
            try? FileManager.default.removeItem(at: file.url)
            total -= file.size
            // Some way under, so this does not run again after the next few pictures.
            if total <= limit * 9 / 10 { break }
        }
    }
}
