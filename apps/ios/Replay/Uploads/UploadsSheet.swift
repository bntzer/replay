import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The + in the corner: choose photos and videos to add, and see how the ones on their way are doing.
struct AddButton: View {
    @Environment(LibraryModel.self) private var library
    @State private var pickingPhotos = false
    @State private var pickingFiles = false
    @State private var showingUploads = false

    private var queue: UploadQueue { .shared }

    var body: some View {
        let entries = queue.entries(libraryID: library.libraryID)
        let summary = UploadRules.summary(entries)
        let busy = queue.preparing > 0 || entries.contains { $0.state.isBusy }
        let problems = entries.contains { $0.state.isProblem }

        Menu {
            Button("Choose from Photos", systemImage: "photo.on.rectangle") { pickingPhotos = true }
            Button("Choose files", systemImage: "folder") { pickingFiles = true }
            if !entries.isEmpty || queue.preparing > 0 {
                Section {
                    Button(entries.isEmpty ? "Getting files ready" : summary.text, systemImage: "arrow.up.circle") {
                        showingUploads = true
                    }
                }
            }
        } label: {
            Image(systemName: problems ? "exclamationmark.arrow.triangle.2.circlepath" : busy ? "arrow.up.circle" : "plus")
        }
        .accessibilityLabel(busy ? "Add photos and videos. \(summary.text)" : "Add photos and videos")
        .sheet(isPresented: $pickingPhotos) {
            PhotoPicker { results in
                pickingPhotos = false
                guard !results.isEmpty else { return }
                UploadIntake.take(results, uid: library.user.uid, libraryID: library.libraryID)
                showingUploads = true
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $pickingFiles, allowedContentTypes: [.image, .movie], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result, !urls.isEmpty else { return }
            UploadIntake.take(files: urls, uid: library.user.uid, libraryID: library.libraryID)
            showingUploads = true
        }
        .sheet(isPresented: $showingUploads) {
            UploadsSheet().environment(library)
        }
    }
}

/// The files on their way in, with the same states as the web app's upload panel.
struct UploadsSheet: View {
    @Environment(LibraryModel.self) private var library
    @Environment(\.dismiss) private var dismiss

    private var queue: UploadQueue { .shared }

    var body: some View {
        // Whether something has stalled depends on the clock, so the list is looked at again now and then.
        TimelineView(.periodic(from: .now, by: 20)) { timeline in
            let entries = queue.entries(libraryID: library.libraryID, now: timeline.date)
            let summary = UploadRules.summary(entries)
            let sending = entries.contains { $0.state == .waiting || $0.state == .uploading }

            NavigationStack {
                List {
                    Section {
                        if queue.preparing > 0 {
                            HStack(spacing: 12) {
                                ProgressView()
                                Text("Getting \(queue.preparing) \(queue.preparing == 1 ? "file" : "files") ready to send")
                                    .font(.brand(.subheadline))
                                    .foregroundStyle(Theme.pencil)
                            }
                            .pageRow()
                        }
                        ForEach(entries) { entry in
                            UploadRow(entry: entry, hold: queue.hold, libraryID: library.libraryID)
                                .pageRow()
                        }
                    } footer: {
                        if sending || queue.preparing > 0 { Text(footnote) }
                    }
                }
                .scrollContentBackground(.hidden)
                .background(Theme.paper)
                .overlay {
                    if entries.isEmpty, queue.preparing == 0 {
                        ContentUnavailableView(
                            "Nothing on its way",
                            systemImage: "arrow.up.circle",
                            description: Text("Photos and videos you add show here until they are in the library.")
                        )
                    }
                }
                .navigationTitle(title(entries: entries, summary: summary))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        if summary.finished > 0 {
                            Button("Clear") { queue.clearFinished(libraryID: library.libraryID) }
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") { dismiss() }.fontWeight(.semibold)
                    }
                }
            }
        }
        .paperSheet()
        .presentationDetents([.medium, .large])
    }

    private func title(entries: [UploadEntry], summary: UploadRules.Summary) -> String {
        if entries.isEmpty { return queue.preparing > 0 ? "Getting files ready" : "Uploads" }
        return [summary.text, summary.failed].compactMap { $0 }.joined(separator: " · ")
    }

    private var footnote: String {
        switch queue.hold {
        case .wifi: "Uploads are waiting for Wi-Fi. To send them now, turn on “Use mobile data for uploads” in the menu."
        case .offline: "Uploads carry on when there is a connection again."
        case nil: "Uploads carry on when you leave Replay or lock your \(UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone")."
        }
    }
}

private struct UploadRow: View {
    let entry: UploadEntry
    let hold: UploadHold?
    let libraryID: String

    private var queue: UploadQueue { .shared }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.fileName).font(.brand(.subheadline)).lineLimit(1).truncationMode(.middle)
                    HStack(spacing: 4) {
                        if entry.state == .ready {
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.cyan).accessibilityHidden(true)
                        }
                        Text(UploadRules.detail(entry, hold: hold))
                            .foregroundStyle(entry.state.isProblem ? Theme.danger : Theme.pencil)
                    }
                    .font(.brand(.caption))
                }
                Spacer(minLength: 0)
                if entry.state.isProblem, entry.canRetry {
                    Button("Try again") { queue.retry(entry.key, libraryID: libraryID) }
                        .buttonStyle(StickerButtonStyle(wide: false))
                }
                if entry.state.isRemovable {
                    Button {
                        queue.dismiss(entry.key, libraryID: libraryID)
                    } label: {
                        Image(systemName: "xmark").font(.footnote.weight(.semibold)).frame(width: 32, height: 32)
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(Theme.pencil)
                    .accessibilityLabel(entry.state == .uploading || entry.state == .waiting ? "Cancel \(entry.fileName)" : "Dismiss \(entry.fileName)")
                }
            }
            if entry.state == .uploading {
                ProgressBar(value: entry.progress)
                    .accessibilityLabel("\(entry.fileName): \(entry.state.label)")
            } else if entry.state == .processing {
                PulsingBar().accessibilityLabel("\(entry.fileName): \(entry.state.label)")
            }
            if entry.state.isProblem, let failure = entry.failure {
                Text(failure).font(.brand(.caption)).foregroundStyle(Theme.pencil)
            }
        }
        .padding(.vertical, 2)
    }
}

/// Red filling a mustard track.
private struct ProgressBar: View {
    let value: Double

    var body: some View {
        GeometryReader { proxy in
            Theme.accent.frame(width: proxy.size.width * min(1, max(0, value)))
        }
        .frame(height: 6)
        .background(Theme.label)
        .clipShape(Capsule())
        .overlay(Capsule().strokeBorder(Theme.ink, lineWidth: 1))
        .accessibilityValue(Text(min(1, max(0, value)), format: .percent.precision(.fractionLength(0))))
    }
}

/// A full bar that breathes, for work whose progress is not known.
private struct PulsingBar: View {
    @State private var dim = false

    var body: some View {
        Capsule()
            .fill(Theme.accent)
            .frame(height: 6)
            .opacity(dim ? 0.35 : 1)
            .background(Theme.label, in: Capsule())
            .overlay(Capsule().strokeBorder(Theme.ink, lineWidth: 1))
            .animation(.easeInOut(duration: 1).repeatForever(autoreverses: true), value: dim)
            .onAppear { dim = true }
            .accessibilityAddTraits(.updatesFrequently)
    }
}
