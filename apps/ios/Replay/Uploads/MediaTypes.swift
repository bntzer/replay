import Foundation

/// What the library accepts, judged by file name. The Swift counterpart of `packages/shared/src/media.ts`.
enum MediaTypes {
    private static let photoTypes: [String: String] = [
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "png": "image/png",
        "heic": "image/heic",
        "heif": "image/heif",
        "webp": "image/webp",
        "gif": "image/gif",
        "tif": "image/tiff",
        "tiff": "image/tiff",
    ]

    private static let videoTypes: [String: String] = [
        "mp4": "video/mp4",
        "mov": "video/quicktime",
        "m4v": "video/x-m4v",
        "avi": "video/x-msvideo",
        "mpg": "video/mpeg",
        "mpeg": "video/mpeg",
        "mkv": "video/x-matroska",
        "wmv": "video/x-ms-wmv",
        "3gp": "video/3gpp",
        "3g2": "video/3gpp2",
        "mts": "video/mp2t",
        "m2ts": "video/mp2t",
        "ts": "video/mp2t",
        "dv": "video/x-dv",
        "vob": "video/mpeg",
        "webm": "video/webm",
        "flv": "video/x-flv",
        "asf": "video/x-ms-asf",
        "divx": "video/x-msvideo",
        "mxf": "application/mxf",
        "mod": "video/mpeg",
        "tod": "video/mpeg",
    ]

    private static let mib: Int64 = 1024 * 1024

    /// Uploads travel in parts of this size. Every part but the last must be exactly this big.
    static let partBytes: Int64 = 16 * mib
    static let maxPhotoBytes: Int64 = 200 * mib
    static let maxVideoBytes: Int64 = 4096 * mib
    static let fileNameMaxLength = 255

    static func maxBytes(_ kind: ItemKind) -> Int64 {
        kind == .photo ? maxPhotoBytes : maxVideoBytes
    }

    /// Lower-case extension without the dot, or "" when there is none.
    static func fileExtension(of fileName: String) -> String {
        let base = fileName.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? fileName
        guard let dot = base.lastIndex(of: "."), dot != base.startIndex else { return "" }
        return base[base.index(after: dot)...].lowercased()
    }

    /// What a file is. Nil for anything the library does not hold.
    static func kind(of fileName: String) -> ItemKind? {
        let ext = fileExtension(of: fileName)
        if photoTypes[ext] != nil { return .photo }
        if videoTypes[ext] != nil { return .video }
        return nil
    }

    static func contentType(of fileName: String) -> String {
        let ext = fileExtension(of: fileName)
        return photoTypes[ext] ?? videoTypes[ext] ?? "application/octet-stream"
    }

    /// Why a file cannot be added, in the web app's words. Nil when it can.
    static func refusal(fileName: String, bytes: Int64) -> String? {
        guard let kind = kind(of: fileName) else { return "Only photos and videos can be added." }
        if bytes <= 0 { return "This file is empty." }
        if bytes > maxBytes(kind) {
            return kind == .photo ? "This photo is too large to add." : "This video is too large to add here (the limit is 4 GB)."
        }
        // Counted as the server counts it.
        if fileName.utf16.count > fileNameMaxLength { return "This file has too long a name." }
        return nil
    }
}
