import FirebaseAuth
import Foundation
import Photos
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Takes what was picked, from the photo library or from Files, copies it into staging as it
/// is, and hands it to the queue. Nothing is converted: a HEIC stays a HEIC.
enum UploadIntake {
    /// From the system's photo picker, which needs no permission to the photo library.
    @MainActor
    static func take(_ results: [PHPickerResult], uid: String, libraryID: String) {
        guard !results.isEmpty else { return }
        UploadQueue.shared.willAdd(results.count)
        Task.detached(priority: .userInitiated) {
            // One at a time: each is a copy of a whole file.
            for result in results {
                let pick = await stage(result.itemProvider)
                await UploadQueue.shared.add(pick, uid: uid, libraryID: libraryID)
            }
        }
    }

    /// From the Files app.
    @MainActor
    static func take(files: [URL], uid: String, libraryID: String) {
        guard !files.isEmpty else { return }
        UploadQueue.shared.willAdd(files.count)
        Task.detached(priority: .userInitiated) {
            for url in files {
                let pick = stage(file: url)
                await UploadQueue.shared.add(pick, uid: uid, libraryID: libraryID)
            }
        }
    }

    private static func newJobID() -> String {
        "local-\(UUID().uuidString.lowercased())"
    }

    private static func refused(_ jobID: String, name: String?, _ reason: String) -> StagedPick {
        UploadStaging.remove(jobID: jobID)
        return StagedPick(jobID: jobID, main: StagedFile(fileName: name ?? "File", bytes: 0), refusal: reason)
    }

    // MARK: Files

    private static func stage(file url: URL) -> StagedPick {
        let jobID = newJobID()
        // Files outside the app are only readable between these two calls.
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return stage(copyOf: url, jobID: jobID)
    }

    /// Stages one file under its own name. Size and type are checked first, so that a file
    /// that will be refused is not copied.
    private static func stage(copyOf url: URL, named name: String? = nil, jobID: String) -> StagedPick {
        let name = name ?? url.lastPathComponent
        let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey, .creationDateKey])
        if let size = values?.fileSize, let refusal = MediaTypes.refusal(fileName: name, bytes: Int64(size)) {
            return refused(jobID, name: name, refusal)
        }
        do {
            let bytes = try UploadStaging.split(url, jobID: jobID, slot: .main)
            // Photos hands over copies it has just made. Where the two dates differ, the earlier is the file's own.
            let dates = [values?.contentModificationDate, values?.creationDate].compactMap { $0 }
            return StagedPick(
                jobID: jobID,
                main: StagedFile(fileName: name, bytes: bytes),
                lastModifiedMs: dates.min().map { Int64(($0.timeIntervalSince1970 * 1000).rounded()) }
            )
        } catch {
            return refused(jobID, name: name, error.localizedDescription)
        }
    }

    // MARK: The photo library

    private static func stage(_ provider: NSItemProvider) async -> StagedPick {
        let jobID = newJobID()
        // A Live Photo is two files, and both go.
        if provider.canLoadObject(ofClass: PHLivePhoto.self), let pick = await stageLivePhoto(provider, jobID: jobID) {
            return pick
        }
        UploadStaging.remove(jobID: jobID)

        // The first type offered is the file as it is. Later ones are conversions.
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        guard let type = types.first(where: { $0.conforms(to: .movie) || $0.conforms(to: .image) }) else {
            return refused(jobID, name: provider.suggestedName, "Only photos and videos can be added.")
        }
        return await withCheckedContinuation { continuation in
            // The file handed over is only there until this block returns, so it is copied inside it.
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                guard let url else {
                    continuation.resume(returning: refused(jobID, name: provider.suggestedName, UploadStaging.Failure.unreadable.localizedDescription))
                    return
                }
                continuation.resume(returning: stage(copyOf: url, named: fileName(for: url, type: type, suggested: provider.suggestedName), jobID: jobID))
            }
        }
    }

    /// The name to file something under: the one it arrived with, as long as that says what kind of file it is.
    private static func fileName(for url: URL, type: UTType, suggested: String?) -> String {
        let name = url.lastPathComponent
        if MediaTypes.kind(of: name) != nil { return name }
        guard let ext = type.preferredFilenameExtension else { return name }
        return "\(suggested ?? url.deletingPathExtension().lastPathComponent).\(ext)"
    }

    /// Stages the still and the clip of a Live Photo. Nil when it turns out not to be one,
    /// or its two files cannot be had, in which case it is taken as an ordinary photo.
    private static func stageLivePhoto(_ provider: NSItemProvider, jobID: String) async -> StagedPick? {
        let livePhoto: PHLivePhoto? = await withCheckedContinuation { continuation in
            provider.loadObject(ofClass: PHLivePhoto.self) { object, _ in
                continuation.resume(returning: object as? PHLivePhoto)
            }
        }
        guard let livePhoto else { return nil }
        let resources = PHAssetResource.assetResources(for: livePhoto)
        guard let still = resources.first(where: { $0.type == .photo }),
              let clip = resources.first(where: { $0.type == .pairedVideo }),
              MediaTypes.kind(of: still.originalFilename) == .photo,
              MediaTypes.kind(of: clip.originalFilename) == .video
        else { return nil }

        let scratch = FileManager.default.temporaryDirectory.appending(path: jobID, directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: scratch) }
        do {
            try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
            let stillFile = scratch.appending(path: "still")
            let clipFile = scratch.appending(path: "clip")
            try await write(still, to: stillFile)
            try await write(clip, to: clipFile)
            let stillBytes = try UploadStaging.split(stillFile, jobID: jobID, slot: .main)
            let clipBytes = try UploadStaging.split(clipFile, jobID: jobID, slot: .live)
            guard stillBytes > 0, clipBytes > 0 else { throw UploadStaging.Failure.unreadable }
            return StagedPick(
                jobID: jobID,
                main: StagedFile(fileName: still.originalFilename, bytes: stillBytes),
                live: StagedFile(fileName: clip.originalFilename, bytes: clipBytes)
            )
        } catch {
            UploadStaging.remove(jobID: jobID)
            return nil
        }
    }

    private static func write(_ resource: PHAssetResource, to url: URL) async throws {
        let options = PHAssetResourceRequestOptions()
        // Photos kept in iCloud are fetched.
        options.isNetworkAccessAllowed = true
        try await PHAssetResourceManager.default().writeData(for: resource, toFile: url, options: options)
    }
}

/// The system's photo picker, set to hand files over as they are.
struct PhotoPicker: UIViewControllerRepresentable {
    let onPick: ([PHPickerResult]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var configuration = PHPickerConfiguration()
        configuration.selectionLimit = 0
        configuration.filter = .any(of: [.images, .videos])
        // Without this the picker converts HEIC to JPEG and HEVC to H.264.
        configuration.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: PHPickerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator {
        Coordinator(onPick: onPick)
    }

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let onPick: ([PHPickerResult]) -> Void

        init(onPick: @escaping ([PHPickerResult]) -> Void) {
            self.onPick = onPick
        }

        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            onPick(results)
        }
    }
}
