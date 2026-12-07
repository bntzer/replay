import Observation
import SwiftUI
import UIKit

/// A file fetched to the phone, ready to hand to the share sheet.
struct SharedFile: Identifiable, Equatable {
    let url: URL
    var id: URL { url }
}

/// Fetches an item's original file so that it can be shared or saved, saying how far along it is.
@MainActor
@Observable
final class OriginalDownload {
    /// How much has arrived, from 0 to 1. Nil when nothing is being fetched.
    private(set) var fraction: Double?
    /// The fetched file, for as long as the share sheet is up.
    var ready: SharedFile?

    @ObservationIgnored private var task: URLSessionDownloadTask?
    @ObservationIgnored private var watching: NSKeyValueObservation?

    /// Originals are kept under the name they had, in a folder of their own that is emptied afterwards.
    private static var folder: URL { FileManager.default.temporaryDirectory.appending(path: "originals") }

    func start(url: URL, fileName: String, onFailure: @escaping @MainActor () -> Void) {
        cancel()
        finish()
        fraction = 0
        let name = Self.safeName(fileName)
        let task = URLSession.shared.downloadTask(with: url) { [weak self] location, response, _ in
            // The file is gone as soon as this returns, so it is moved before anything else.
            var moved: URL?
            if let location, (response as? HTTPURLResponse)?.statusCode == 200 {
                let target = Self.folder.appending(path: UUID().uuidString).appending(path: name)
                try? FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                if (try? FileManager.default.moveItem(at: location, to: target)) != nil { moved = target }
            }
            Task { @MainActor in
                guard let self, self.fraction != nil else {
                    // Cancelled while it was finishing.
                    if let moved { try? FileManager.default.removeItem(at: moved.deletingLastPathComponent()) }
                    return
                }
                self.fraction = nil
                self.task = nil
                if let moved { self.ready = SharedFile(url: moved) } else { onFailure() }
            }
        }
        watching = task.progress.observe(\.fractionCompleted) { [weak self] progress, _ in
            let value = progress.fractionCompleted
            Task { @MainActor in
                if let self, self.fraction != nil { self.fraction = value }
            }
        }
        self.task = task
        task.resume()
    }

    func cancel() {
        fraction = nil
        watching = nil
        task?.cancel()
        task = nil
    }

    /// Call when the share sheet closes. Nothing fetched is kept.
    func finish() {
        ready = nil
        try? FileManager.default.removeItem(at: Self.folder)
    }

    /// The name the file had, without anything that would take it out of its folder.
    nonisolated static func safeName(_ fileName: String) -> String {
        let name = fileName.split(whereSeparator: { $0 == "/" || $0 == "\\" || $0 == ":" }).last.map(String.init) ?? ""
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty || trimmed.hasPrefix(".") ? "original" : trimmed
    }
}

/// The system share sheet: save to Photos or Files, AirDrop, Messages and the rest.
struct ActivityView: UIViewControllerRepresentable {
    let urls: [URL]
    let onDone: () -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: urls, applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, _ in onDone() }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
